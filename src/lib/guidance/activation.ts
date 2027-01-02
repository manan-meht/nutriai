import type { SupabaseClient } from "@supabase/supabase-js";

import {
  mapDerivedToLegacyActivityLevel,
  type ActivityLevel,
  type DerivedActivityLevel,
  type MetabolicEquationSex,
  type NutritionGoal,
} from "@nutriai/health-scoring";

import {
  authorizeGuidanceActivation,
  authorizeGuidanceDeactivation,
  authorizeTargetAdjustment,
  type ActivatedVia,
  type AuthorizationResult,
  type GuidanceActor,
  type GuidanceContactFacts,
  type GuidanceContactType,
} from "./authorization";
import { localDate } from "./daily-totals";
import { NUTRITION_POLICY_VERSION, proposeTargets, type PolicyResult, type ProposedTargets } from "./policy";
import { screenForGuidance } from "./screening";
import { loadReleaseState, type ReleaseBlocker, type ReleaseState } from "./release";

// Turning Guidance on, and off again.
//
// Activation is two server calls, because the brief requires a review step
// showing proposed targets before anything is switched on:
//
//   proposeActivation  → screens, computes, returns targets to show
//   confirmActivation  → screens and computes AGAIN, then writes
//
// confirmActivation deliberately does not accept the targets it is
// confirming. They arrive at the browser in the proposal and could come
// back altered; recomputing from the answers means the only way to change
// a target is to change an answer, and the only numbers ever stored are
// ones the policy produced on this server. The round trip costs nothing —
// the policy is pure arithmetic — and it removes a whole class of bug
// where a stale or edited proposal becomes somebody's calorie target.
//
// Every entry point re-checks permission and the release gate. None of
// them trusts that a previous call did.
//
// A tracked person is an adults_contacts row (the family product) or, since
// 0069, a gym_clients row (coaching). `contactType` says which, and
// defaults to "adults". The Guidance tables point at them through
// adults_contact_id or gym_client_id. Every query below names its subject
// through guidanceSubjectColumn, so one type's id can never be matched
// against the other's column.

export interface GuidanceSetupAnswers {
  // Measurements and goals — these produce the targets.
  ageYears: number | null;
  heightCm: number | null;
  weightKg: number | null;
  metabolicEquationSex: MetabolicEquationSex | null;
  activityLevel: ActivityLevel | null;
  goals: NutritionGoal[];

  // Suitability screening. Stored apart from everything else; never read
  // back by a caregiver or coach, even one who answered on the person's
  // behalf — see authorization.canReadScreeningAnswers.
  isPregnantOrBreastfeeding: boolean | null;
  hasEatingDisorderHistory: boolean | null;
  conditionsOrMedications: string | null;

  // Preferences. These shape what gets suggested, never what the targets
  // are, so a missing answer here is not a reason to withhold a target.
  timezone: string;
  mealsPerDay: number | null;
  usualMealTimes: string[] | null;
  cookingAccess: "full_kitchen" | "limited" | "none" | "unknown" | null;
  cuisines: string[];
  allergies: string[];
  avoidedFoods: string[];
}

export type GuidanceMode = "tracking" | "guidance";

export interface GuidanceState {
  mode: GuidanceMode;
  activatedAt: string | null;
  activatedVia: ActivatedVia | null;
  activatedPolicyVersion: string | null;
  deactivatedAt: string | null;
  /** True when a row exists at all. Absence means Tracking and has never
   * been otherwise — distinct from a row that says 'tracking' because the
   * person switched back, which keeps its activation history. */
  hasEverActivated: boolean;
}

export type ActivationFailure =
  | { ok: false; kind: "not_found" }
  | { ok: false; kind: "forbidden"; reason: string; message: string }
  | { ok: false; kind: "unavailable"; blockers: ReleaseBlocker[]; message: string }
  /** Screening or policy declined. `policy` carries the reasons and the
   * copy to show, including whether the remedy is a question or a
   * referral. */
  | { ok: false; kind: "declined"; policy: Exclude<PolicyResult, { outcome: "targets" }> }
  /** A database write failed. Reported, never swallowed: `ok` after a
   * failed write tells someone their targets changed when they did not. */
  | { ok: false; kind: "write_failed"; message: string };

export type ProposalResult =
  | {
      ok: true;
      targets: ProposedTargets;
      explanation: string;
      notes: string[];
      policyVersion: string;
      /** The policy behind these numbers has not been clinically reviewed
       * and this environment is only allowed to show them because it is
       * not production. Any screen that renders them must say so. */
      isPreviewOnly: boolean;
    }
  | ActivationFailure;

export type ConfirmResult =
  | { ok: true; mode: "guidance"; targets: ProposedTargets; effectiveFrom: string; activatedVia: ActivatedVia }
  | ActivationFailure;

export type DeactivateResult = { ok: true; mode: "tracking" } | ActivationFailure;

export type AdjustResult =
  | { ok: true; targets: ProposedTargets; effectiveFrom: string }
  | ActivationFailure
  /** A number outside ADJUSTMENT_BOUNDS. Says which, so the form can mark it. */
  | { ok: false; kind: "invalid"; field: keyof ProposedTargets; message: string };

/** What a hand-set target may be. A typo guard, not clinical advice: wide
 * enough for any adult a coach would plausibly program for, narrow enough
 * that "200" for calories or "2000" for protein can't be saved by
 * accident. The 800 kcal floor sits below the policy's 1,200 automation
 * floor on purpose: a coach may knowingly program a small, older client's
 * maintenance, which the policy itself allows. */
export const ADJUSTMENT_BOUNDS: Record<keyof ProposedTargets, { min: number; max: number; label: string; unit: string }> = {
  caloriesKcal: { min: 800, max: 6000, label: "Calories", unit: "kcal" },
  proteinG: { min: 20, max: 400, label: "Protein", unit: "g" },
  carbsG: { min: 0, max: 900, label: "Carbs", unit: "g" },
  fatG: { min: 10, max: 300, label: "Fat", unit: "g" },
  fiberG: { min: 0, max: 100, label: "Fiber", unit: "g" },
};

export const UNAVAILABLE_MESSAGE = "Nutrition Guidance isn't available yet. You can keep logging meals as usual.";

export const WRITE_FAILED_MESSAGE = "We couldn't save that just now. Please try again in a moment.";

/** The write errors these functions check. Postgrest's error, or anything
 * else carrying a message. */
type WriteError = { message: string } | null;

/** The column a Guidance table uses to point at a tracked person of this
 * type. */
export function guidanceSubjectColumn(contactType: GuidanceContactType): "adults_contact_id" | "gym_client_id" {
  return contactType === "gym" ? "gym_client_id" : "adults_contact_id";
}

export type ContactFacts = GuidanceContactFacts & { timezone: string; fullName: string | null };

/** Exported so the Guidance screen (view.ts) decides what to show from the
 * same facts these entry points authorize against, rather than a second
 * reading of ownership that could drift from this one. */
export async function loadContactFacts(
  db: SupabaseClient,
  contactId: string,
  contactType: GuidanceContactType = "adults"
): Promise<ContactFacts | null> {
  if (contactType === "gym") {
    const { data } = await db
      .from("gym_clients")
      .select("id, trainer_id, timezone, full_name")
      .eq("id", contactId)
      .maybeSingle();
    if (!data) return null;
    return {
      contactId: data.id,
      contactType: "gym",
      caregiverId: data.trainer_id ?? null,
      // gym_clients.relationship_type only ever holds 'coach_client'.
      relationshipType: "coach_client",
      timezone: data.timezone ?? "Asia/Kolkata",
      fullName: data.full_name ?? null,
    };
  }

  const { data } = await db
    .from("adults_contacts")
    .select("id, caregiver_id, relationship_type, timezone, full_name")
    .eq("id", contactId)
    .maybeSingle();
  if (!data) return null;
  return {
    contactId: data.id,
    contactType: "adults",
    caregiverId: data.caregiver_id ?? null,
    relationshipType: data.relationship_type === "self" ? "self" : "family_caregiver",
    timezone: data.timezone ?? "Asia/Kolkata",
    fullName: data.full_name ?? null,
  };
}

export function forbidden(result: Extract<AuthorizationResult, { allowed: false }>): ActivationFailure {
  return { ok: false, kind: "forbidden", reason: result.reason, message: result.message };
}

export function unavailable(release: ReleaseState): ActivationFailure {
  return { ok: false, kind: "unavailable", blockers: release.blockers, message: UNAVAILABLE_MESSAGE };
}

export function writeFailed(step: string, error: NonNullable<WriteError>): ActivationFailure {
  // The step and the database's own message only. Never the answers: they
  // include pregnancy and eating-disorder history.
  console.error(`[guidance] ${step} failed:`, error.message);
  return { ok: false, kind: "write_failed", message: WRITE_FAILED_MESSAGE };
}

/** Records what was answered and what was decided, every time it is
 * decided — including when the answer is "supported", and including when
 * the person then abandons the review step. The row is the audit trail for
 * a decision about somebody's body, so it is not conditional on them going
 * on to accept the result — and for the same reason, a failure to record it
 * stops the flow rather than going unnoticed. */
async function recordScreening(
  db: SupabaseClient,
  facts: GuidanceContactFacts,
  answers: GuidanceSetupAnswers
): Promise<WriteError> {
  const column = guidanceSubjectColumn(facts.contactType);
  const screening = screenForGuidance({
    ageYears: answers.ageYears,
    heightCm: answers.heightCm,
    weightKg: answers.weightKg,
    metabolicEquationSex: answers.metabolicEquationSex,
    isPregnantOrBreastfeeding: answers.isPregnantOrBreastfeeding,
    hasEatingDisorderHistory: answers.hasEatingDisorderHistory,
    conditionsOrMedications: answers.conditionsOrMedications,
  });

  const { error } = await db.from("nutrition_guidance_screening").upsert(
    {
      [column]: facts.contactId,
      answers: {
        ageYears: answers.ageYears,
        heightCm: answers.heightCm,
        weightKg: answers.weightKg,
        metabolicEquationSex: answers.metabolicEquationSex,
        isPregnantOrBreastfeeding: answers.isPregnantOrBreastfeeding,
        hasEatingDisorderHistory: answers.hasEatingDisorderHistory,
        conditionsOrMedications: answers.conditionsOrMedications,
      },
      outcome: screening.outcome,
      outcome_reasons: screening.reasons,
      screened_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
    { onConflict: column }
  );

  return error;
}

/** Everything in a nutrition_targets row except who it belongs to and when
 * it starts. */
type TargetRow = Record<string, unknown>;

/**
 * Makes `row` the person's current target from `effectiveFrom` on.
 *
 * The usual move is to close the open row at effectiveFrom and insert the
 * new one. The schema allows exactly one open row per person, so the insert
 * cannot come first. The schema also requires effective_to > effective_from,
 * so a row that itself starts on effectiveFrom cannot be closed there: that
 * would give it an empty range, and the database refuses. That row is
 * replaced in place instead. It happens when someone returns to Tracking and
 * switches back on the same day, or retries a confirm whose mode write
 * failed. A target superseded on its first day governed no day at all, so
 * no historical view loses anything. A row dated after effectiveFrom (the
 * timezone moved west) is treated the same way.
 */
async function writeCurrentTarget(
  db: SupabaseClient,
  facts: GuidanceContactFacts,
  effectiveFrom: string,
  row: TargetRow
): Promise<WriteError> {
  const column = guidanceSubjectColumn(facts.contactType);
  const { data: current, error: readError } = await db
    .from("nutrition_targets")
    .select("id, effective_from")
    .eq(column, facts.contactId)
    .is("effective_to", null)
    .maybeSingle();
  if (readError) return readError;

  if (current && current.effective_from >= effectiveFrom) {
    const { error } = await db
      .from("nutrition_targets")
      .update({ ...row, effective_from: effectiveFrom })
      .eq("id", current.id);
    return error;
  }

  if (current) {
    const { error } = await db.from("nutrition_targets").update({ effective_to: effectiveFrom }).eq("id", current.id);
    if (error) return error;
  }

  const { error: insertError } = await db
    .from("nutrition_targets")
    .insert({ [column]: facts.contactId, effective_from: effectiveFrom, ...row });
  if (insertError && current) {
    // Reopen the row just closed, so a failed insert leaves the previous
    // target current rather than none at all. Best effort: the caller
    // reports the failure either way.
    await db.from("nutrition_targets").update({ effective_to: null }).eq("id", current.id);
  }
  return insertError;
}

function runPolicy(answers: GuidanceSetupAnswers): PolicyResult {
  return proposeTargets({
    ageYears: answers.ageYears,
    heightCm: answers.heightCm,
    weightKg: answers.weightKg,
    metabolicEquationSex: answers.metabolicEquationSex,
    activityLevel: answers.activityLevel,
    goals: answers.goals,
    isPregnantOrBreastfeeding: answers.isPregnantOrBreastfeeding,
    hasEatingDisorderHistory: answers.hasEatingDisorderHistory,
    conditionsOrMedications: answers.conditionsOrMedications,
  });
}

/** Current mode for a contact. Safe for any viewer with access to the
 * person's data: it carries no screening answers and no targets. */
export async function getGuidanceState(
  db: SupabaseClient,
  contactId: string,
  contactType: GuidanceContactType = "adults"
): Promise<GuidanceState> {
  const { data } = await db
    .from("nutrition_guidance")
    .select("mode, activated_at, activated_via, activated_policy_version, deactivated_at")
    .eq(guidanceSubjectColumn(contactType), contactId)
    .maybeSingle();

  if (!data) {
    return {
      mode: "tracking",
      activatedAt: null,
      activatedVia: null,
      activatedPolicyVersion: null,
      deactivatedAt: null,
      hasEverActivated: false,
    };
  }

  return {
    mode: data.mode === "guidance" ? "guidance" : "tracking",
    activatedAt: data.activated_at ?? null,
    activatedVia: (data.activated_via as ActivatedVia | null) ?? null,
    activatedPolicyVersion: data.activated_policy_version ?? null,
    deactivatedAt: data.deactivated_at ?? null,
    hasEverActivated: data.activated_at != null,
  };
}

/**
 * What the setup flow already knows, so it asks only for what is missing.
 *
 * Everything here is shown for confirmation rather than assumed: a weight
 * recorded eight months ago is a reasonable prefill and a poor basis for a
 * calorie target, and the person is the only one who can say which it is.
 */
export async function buildSetupPrefill(
  db: SupabaseClient,
  contactId: string,
  contactType: GuidanceContactType = "adults"
): Promise<Partial<GuidanceSetupAnswers> | null> {
  // Both tables carry the same profile columns (0027, 0035, 0041).
  const { data } = await db
    .from(contactType === "gym" ? "gym_clients" : "adults_contacts")
    .select(
      "age, date_of_birth, height_cm, weight_kg, metabolic_equation_sex, activity_level, derived_activity_level, primary_nutrition_goal, nutrition_goals, timezone"
    )
    .eq("id", contactId)
    .maybeSingle();
  if (!data) return null;

  const goals: NutritionGoal[] = Array.isArray(data.nutrition_goals)
    ? (data.nutrition_goals as NutritionGoal[])
    : data.primary_nutrition_goal
      ? [data.primary_nutrition_goal as NutritionGoal]
      : [];

  return {
    ageYears: data.age ?? null,
    heightCm: data.height_cm ?? null,
    weightKg: data.weight_kg ?? null,
    metabolicEquationSex: (data.metabolic_equation_sex as MetabolicEquationSex | null) ?? null,
    // derived_activity_level is the behavioural-questions answer and is
    // preferred over the legacy subjective dropdown (see
    // derive-activity-level.ts) when a contact has both. Newer profiles
    // only ever have this one, so without it the question shows up blank.
    activityLevel: data.derived_activity_level
      ? mapDerivedToLegacyActivityLevel(data.derived_activity_level as DerivedActivityLevel)
      : ((data.activity_level as ActivityLevel | null) ?? null),
    goals,
    timezone: data.timezone ?? "Asia/Kolkata",
    // Screening answers are never prefilled. Pregnancy and eating-disorder
    // history are not facts to be carried forward silently from whatever
    // the account holder once typed into a contact form — they are
    // questions to be asked of the person, now.
  };
}

/**
 * Step one: screen, compute, and return what would be set — without
 * switching anything on.
 */
export async function proposeActivation(
  db: SupabaseClient,
  params: { contactId: string; contactType?: GuidanceContactType; actor: GuidanceActor; answers: GuidanceSetupAnswers }
): Promise<ProposalResult> {
  const facts = await loadContactFacts(db, params.contactId, params.contactType);
  if (!facts) return { ok: false, kind: "not_found" };

  const auth = authorizeGuidanceActivation(params.actor, facts);
  if (!auth.allowed) return forbidden(auth);

  const release = await loadReleaseState(db, facts.caregiverId);
  if (!release.canActivate) return unavailable(release);

  const screeningError = await recordScreening(db, facts, params.answers);
  if (screeningError) return writeFailed("recording screening", screeningError);

  const policy = runPolicy(params.answers);
  if (policy.outcome !== "targets") return { ok: false, kind: "declined", policy };

  return {
    ok: true,
    targets: policy.targets,
    explanation: policy.explanation,
    notes: policy.notes,
    policyVersion: policy.policyVersion,
    isPreviewOnly: release.isPreviewOnly,
  };
}

/**
 * Step two: switch Guidance on and store the first target version.
 *
 * Takes the answers again, not the proposal — see the module note.
 */
export async function confirmActivation(
  db: SupabaseClient,
  params: {
    contactId: string;
    contactType?: GuidanceContactType;
    actor: GuidanceActor;
    answers: GuidanceSetupAnswers;
    now?: Date;
  }
): Promise<ConfirmResult> {
  const facts = await loadContactFacts(db, params.contactId, params.contactType);
  if (!facts) return { ok: false, kind: "not_found" };

  const auth = authorizeGuidanceActivation(params.actor, facts);
  if (!auth.allowed) return forbidden(auth);

  const release = await loadReleaseState(db, facts.caregiverId);
  if (!release.canActivate) return unavailable(release);

  const screeningError = await recordScreening(db, facts, params.answers);
  if (screeningError) return writeFailed("recording screening", screeningError);

  const policy = runPolicy(params.answers);
  if (policy.outcome !== "targets") return { ok: false, kind: "declined", policy };

  const now = params.now ?? new Date();
  const timezone = params.answers.timezone || facts.timezone;
  // A target applies to a DAY, and which day "now" belongs to is a
  // question about the person's timezone, not the server's.
  const effectiveFrom = localDate(now.toISOString(), timezone);
  const nowIso = now.toISOString();

  // Three writes, not a transaction, so their order decides what a failure
  // part-way leaves behind. The target goes first. If the mode write then
  // fails, the person has a current target and mode 'tracking', which is
  // exactly the state Return to Tracking leaves, and harmless. The other
  // order could leave mode 'guidance' over the previous target, showing
  // numbers they did not just approve. A retry is safe either way:
  // writeCurrentTarget replaces a target that starts today.
  const targetError = await writeCurrentTarget(db, facts, effectiveFrom, {
    policy_version: policy.policyVersion,
    calories_kcal: policy.targets.caloriesKcal,
    protein_g: policy.targets.proteinG,
    carbs_g: policy.targets.carbsG,
    fat_g: policy.targets.fatG,
    fiber_g: policy.targets.fiberG,
    inputs: policy.inputs,
    explanation: policy.explanation,
    approved_at: nowIso,
    approved_via: auth.activatedVia,
  });
  if (targetError) return writeFailed("writing the target", targetError);

  const subject = guidanceSubjectColumn(facts.contactType);
  const { error: modeError } = await db.from("nutrition_guidance").upsert(
    {
      [subject]: facts.contactId,
      mode: "guidance",
      activated_at: nowIso,
      deactivated_at: null,
      activated_via: auth.activatedVia,
      activated_by_profile_id: params.actor.kind === "caregiver" ? params.actor.profileId : null,
      activated_policy_version: NUTRITION_POLICY_VERSION,
      meals_per_day: params.answers.mealsPerDay,
      usual_meal_times: params.answers.usualMealTimes,
      cooking_access: params.answers.cookingAccess,
      cuisines: params.answers.cuisines,
      allergies: params.answers.allergies,
      avoided_foods: params.answers.avoidedFoods,
      updated_at: nowIso,
    },
    { onConflict: subject }
  );
  if (modeError) return writeFailed("switching the mode on", modeError);

  return { ok: true, mode: "guidance", targets: policy.targets, effectiveFrom, activatedVia: auth.activatedVia };
}

/**
 * Back to Tracking.
 *
 * Writes two fields and deletes nothing. Meals, preferences, targets and
 * check-ins all stay exactly as they are, so switching back and forth
 * costs the person nothing and re-activating resumes where they left off.
 * The current target row keeps its open effective_to on purpose: it was
 * the applicable target for the days it covered, and a historical view of
 * those days must still find it.
 */
export async function returnToTracking(
  db: SupabaseClient,
  params: { contactId: string; contactType?: GuidanceContactType; actor: GuidanceActor; now?: Date }
): Promise<DeactivateResult> {
  const facts = await loadContactFacts(db, params.contactId, params.contactType);
  if (!facts) return { ok: false, kind: "not_found" };

  const auth = authorizeGuidanceDeactivation(params.actor, facts);
  if (!auth.allowed) return forbidden(auth);

  const nowIso = (params.now ?? new Date()).toISOString();
  const { error } = await db
    .from("nutrition_guidance")
    .update({ mode: "tracking", deactivated_at: nowIso, updated_at: nowIso })
    .eq(guidanceSubjectColumn(facts.contactType), facts.contactId);
  // Of the three, this is the failure that most needs saying: someone who
  // asked automated advice to stop must not be told it has when it has not.
  if (error) return writeFailed("returning to tracking", error);

  return { ok: true, mode: "tracking" };
}


/** Where a target row's numbers came from, as adjustTargets records it in
 * the row's inputs. Absent on a row the policy produced. */
export interface TargetAdjustment {
  source: "coach_adjusted";
  /** The policy's numbers the coach started from, for "reset". */
  recommended: ProposedTargets;
  adjustedByProfileId: string;
  note: string | null;
}

/** The policy's numbers behind a target row: the row itself if the policy
 * set it, or what it recorded before a coach adjusted it. */
export function recommendedTargets(row: { inputs: unknown; targets: ProposedTargets }): ProposedTargets {
  const adjustment = (row.inputs as { adjustment?: TargetAdjustment } | null)?.adjustment;
  return adjustment?.recommended ?? row.targets;
}

/**
 * A coach sets the client's targets by hand.
 *
 * Guidance must already be on, with a current target. The numbers start
 * from the policy's and the coach tunes them (see
 * authorizeTargetAdjustment). Unlike confirmActivation, this takes numbers,
 * because setting the numbers IS the decision being made here, and the
 * person making it is a professional. It is recorded that way: approved_via
 * 'coach', the coach's profile, and the policy's numbers kept alongside in
 * the row's inputs, so the targets can always be told apart from the
 * policy's and reset to them.
 */
export async function adjustTargets(
  db: SupabaseClient,
  params: {
    contactId: string;
    contactType?: GuidanceContactType;
    actor: GuidanceActor;
    targets: ProposedTargets;
    note?: string | null;
    now?: Date;
  }
): Promise<AdjustResult> {
  const facts = await loadContactFacts(db, params.contactId, params.contactType);
  if (!facts) return { ok: false, kind: "not_found" };

  const auth = authorizeTargetAdjustment(params.actor, facts);
  if (!auth.allowed) return forbidden(auth);

  const release = await loadReleaseState(db, facts.caregiverId);
  if (!release.canActivate) return unavailable(release);

  for (const [field, bound] of Object.entries(ADJUSTMENT_BOUNDS) as Array<[keyof ProposedTargets, (typeof ADJUSTMENT_BOUNDS)[keyof ProposedTargets]]>) {
    const value = params.targets[field];
    if (!Number.isInteger(value) || value < bound.min || value > bound.max) {
      return {
        ok: false,
        kind: "invalid",
        field,
        message: `${bound.label} must be a whole number from ${bound.min.toLocaleString("en-US")} to ${bound.max.toLocaleString("en-US")} ${bound.unit}.`,
      };
    }
  }

  const state = await getGuidanceState(db, params.contactId, facts.contactType);
  const column = guidanceSubjectColumn(facts.contactType);
  const { data: current } = await db
    .from("nutrition_targets")
    .select("policy_version, calories_kcal, protein_g, carbs_g, fat_g, fiber_g, inputs")
    .eq(column, facts.contactId)
    .is("effective_to", null)
    .maybeSingle();
  // Adjusting is tuning a plan that exists. Without one there is nothing to
  // start from, and the setup flow (with its screening) comes first.
  if (state.mode !== "guidance" || !current) {
    return { ok: false, kind: "forbidden", reason: "not_in_guidance", message: "Set up Guidance first, then adjust the targets." };
  }

  const recommended = recommendedTargets({
    inputs: current.inputs,
    targets: {
      caloriesKcal: Number(current.calories_kcal),
      proteinG: Number(current.protein_g),
      carbsG: Number(current.carbs_g),
      fatG: Number(current.fat_g),
      fiberG: Number(current.fiber_g),
    },
  });
  const note = params.note?.trim().slice(0, 500) || null;
  const adjustment: TargetAdjustment = {
    source: "coach_adjusted",
    recommended,
    adjustedByProfileId: params.actor.kind === "caregiver" ? params.actor.profileId : "",
    note,
  };
  const baseInputs = (current.inputs as Record<string, unknown> | null) ?? {};

  const now = params.now ?? new Date();
  const effectiveFrom = localDate(now.toISOString(), facts.timezone);
  const t = params.targets;
  const error = await writeCurrentTarget(db, facts, effectiveFrom, {
    policy_version: current.policy_version,
    calories_kcal: t.caloriesKcal,
    protein_g: t.proteinG,
    carbs_g: t.carbsG,
    fat_g: t.fatG,
    fiber_g: t.fiberG,
    inputs: { ...baseInputs, adjustment },
    explanation:
      `Set by the coach, adjusting the recommended ${recommended.caloriesKcal.toLocaleString("en-US")} kcal · ` +
      `${recommended.proteinG} g protein · ${recommended.carbsG} g carbs · ${recommended.fatG} g fat · ` +
      `${recommended.fiberG} g fiber.` +
      (note ? ` Coach's note: ${note}` : ""),
    approved_at: now.toISOString(),
    approved_via: auth.activatedVia,
  });
  if (error) return writeFailed("adjusting the target", error);

  return { ok: true, targets: t, effectiveFrom };
}
