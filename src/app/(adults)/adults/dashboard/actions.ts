"use server";

import { createClient, createServiceClient } from "@/lib/supabase/server";
import {
  FAMILY_LIMIT_REACHED_MESSAGE,
  FAMILY_MONTHLY_QUOTA_REACHED_MESSAGE,
  FAMILY_MEMBER_LIMIT,
  SELF_TRACKING_LIMIT,
  effectiveFamilyLimit,
  familyLimitReachedMessage,
  familyMonthlyQuotaReachedMessage,
  startOfCalendarMonthUTC,
} from "@/lib/limits";
import { getEntitlementSnapshot, startTrialIfNeeded } from "@/lib/entitlements/entitlements";
import { FAMILY_LIMIT_ENFORCEMENT_ENABLED } from "@/lib/billing/feature-flags";
import { now } from "@/lib/time/clock";
import type { HumanCorrectionFields } from "@nutriai/dashboard-core";
import { fetchHumanCorrectionsByMealLogId } from "@/lib/nutrition/fetch-human-corrections";
import { getOrCreateInvite, findLatestInvite, regenerateInvite, revokeInvite, updateInviteMetadata, markInviteLinkOpened, toInviteSummary, withInviteErrorHandling } from "@/lib/invites/service";
import { trackInviteEvent } from "@/lib/invites/analytics";
import { findContactByWhatsappNumber } from "@/lib/end-user/otp";
import type { InviteSummary } from "@/lib/invites/types";
import {
  getContacts as getContactsCore,
  getRemovedContacts as getRemovedContactsCore,
  getOrCreateWorkspace,
  fetchSharingPauses,
  isHiddenByPause,
  resolveSignedMealPhotoUrls,
  withoutPausedMeals,
} from "@nutriai/nutrition-core";
import type { AdultsContact, AdultsGoal } from "@nutriai/nutrition-core";
import { deriveActivityLevel, type DailyMovementLevel, type WeeklyModerateActivity, type StrengthExerciseFrequency } from "@nutriai/health-scoring";
import { trackActivityProfileEvent } from "@/lib/food-balance/activity-profile-analytics";
// AdultsContact/AdultsGoal come from @nutriai/nutrition-core, shared with
// apps/mobile-api (see packages/nutrition-core and that app's README) —
// re-exported here so existing importers of these types from this module
// don't need to change. Written as a direct `export type ... from`
// re-export (rather than `import type` + a separate `export type {}`)
// because "use server" files are scanned by Next for server-action exports
// before type erasure, and that scanner doesn't reliably recognize the
// two-statement form as type-only. AdultsMealLog/AdultsContactDetails stay
// defined locally below: they carry the human-correction fields narrowly
// typed against this app's own classification unions (PresenceStatus/
// BalanceStatus/Likelihood, see src/lib/nutrition/human-corrections.ts),
// which the shared package deliberately does not depend on.
export type { AdultsContact, AdultsGoal } from "@nutriai/nutrition-core";

export interface AdultsMealLog {
  id: string;
  contactId: string;
  mealType: string;
  loggedAt: string;
  foods: any[];
  totalCaloriesMin: number;
  totalCaloriesMax: number;
  totalProteinMin: number;
  totalProteinMax: number;
  totalCarbsMin: number;
  totalCarbsMax: number;
  totalFatMin: number;
  totalFatMax: number;
  totalFiberMin: number;
  totalFiberMax: number;
  aiSummary?: string;
  imageUrl?: string;
  /** Retrieval-backed coaching line written after the meal was saved (see
   * src/lib/rag/coaching-suggestions.ts). Absent on meals logged before the
   * feature, or when the write hasn't landed yet. */
  coachingSuggestion?: string;
  /** The emoji this caregiver already sent for this meal, if any — the
   * family-loop reaction (see reactToMeal). */
  myReaction?: string;
  /** Present when a Tistra reviewer has corrected this meal's classification
   * via the Meal Review Console — dashboards should prefer this over the
   * raw AI/heuristic classification. See src/lib/nutrition/human-corrections.ts. */
  humanCorrection?: HumanCorrectionFields;
}

export interface AdultsContactDetails {
  contact: AdultsContact;
  meals: AdultsMealLog[];
}

export async function getOrCreateAdultsWorkspace(userId: string, caregiverName?: string): Promise<{ id: string; name: string; extraCapacity: number; plan: string; createdAt: string }> {
  const admin = createServiceClient();
  const workspace = await getOrCreateWorkspace(admin, userId, "adults", caregiverName);
  return { ...workspace, plan: workspace.plan ?? "family" };
}

/** Persists self-tracking intent on the workspace as soon as it's known
 * (the ?self=1 redirect from /me/add-users), rather than waiting for
 * addSelfContact to flip it once the WhatsApp invite is actually claimed.
 * Without this, a user who lands on the dashboard again before finishing
 * self-setup (e.g. after a refresh, or skipping and coming back later) has
 * no persisted signal that they're on the self plan — the dashboard falls
 * back to family_caregiver copy ("Add someone to get started", family
 * pricing) even though they never intended to track anyone but themselves. */
export async function markWorkspaceSelfPlan(workspaceId: string): Promise<void> {
  const admin = createServiceClient();
  await admin.from("workspaces").update({ plan: "self" }).eq("id", workspaceId).eq("plan", "family");
}

export async function getContacts(workspaceId: string): Promise<AdultsContact[]> {
  const supabase = await createClient();
  return getContactsCore(workspaceId, supabase, createServiceClient());
}

/** Previously-removed family members — data preserved and viewable, but they
 * no longer count as active and can't be logged against going forward. */
export async function getRemovedContacts(workspaceId: string): Promise<AdultsContact[]> {
  const supabase = await createClient();
  return getRemovedContactsCore(workspaceId, supabase, createServiceClient());
}

/** Soft-delete: preserves the contact's historical data (meals, goals) while
 * freeing an *active* slot. Does not refund this calendar month's add quota
 * — see supabase/migrations/0004_soft_delete_and_monthly_quota.sql. */
export async function removeContact(contactId: string): Promise<void> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");

  const { error } = await supabase
    .from("adults_contacts")
    .update({ deleted_at: now().toISOString() })
    .eq("id", contactId)
    .eq("caregiver_id", user.id);

  if (error) throw new Error(error.message);
}

export async function getContactDetails(contactId: string): Promise<AdultsContactDetails | null> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;

  // Widened from a 30-day window so the dashboard's date-range selector
  // (up to "This year"/"All time") has real data to filter client-side —
  // see DateRangeSelector / getDateRangeBounds in
  // src/lib/dashboard/date-range.ts. 400 days covers a full year plus
  // slack without an unbounded query; there's no pagination here yet, so
  // this is a pragmatic cap rather than a true "all time" fetch.
  const since = new Date();
  since.setDate(since.getDate() - 400);

  const [contactRes, mealsRes] = await Promise.all([
    supabase
      .from("adults_contacts")
      .select("*, goals:adults_contact_goals(*)")
      .eq("id", contactId)
      .eq("caregiver_id", user.id)
      .single(),
    supabase
      .from("meal_logs")
      .select("*")
      .eq("adults_contact_id", contactId)
      .gte("logged_at", since.toISOString())
      .order("logged_at", { ascending: false }),
  ]);

  if (!contactRes.data) return null;
  const c = contactRes.data;
  // While they have sharing paused, nothing they logged since is shown or
  // counted here.
  const sharingPausedAt = (await fetchSharingPauses(createServiceClient(), [c]))[contactId];
  const rawMeals = withoutPausedMeals(mealsRes.data ?? [], sharingPausedAt);

  // whatsapp_conversations has RLS enabled with no policies (service-role
  // only, same "internal-only table" convention as payment_webhook_events)
  // — needs the admin client, unlike everything else here, which is fine
  // through the RLS-scoped caregiver session above.
  const { data: conversation } = await createServiceClient()
    .from("whatsapp_conversations")
    .select("last_message_at")
    .eq("adults_contact_id", contactId)
    .maybeSingle();

  const contact: AdultsContact = {
    id: c.id,
    workspaceId: c.workspace_id,
    fullName: c.full_name,
    whatsappNumber: c.whatsapp_number,
    relationship: c.relationship,
    relationshipType: c.relationship_type ?? "family_caregiver",
    age: c.age,
    gender: c.gender,
    weightKg: c.weight_kg,
    heightCm: c.height_cm,
    healthNotes: c.health_notes,
    inviteSentAt: c.invite_sent_at,
    inviteAcceptedAt: c.invite_accepted_at,
    lastMessageAt: conversation?.last_message_at ?? undefined,
    createdAt: c.created_at,
    trackedBiomarkers: c.tracked_biomarkers ?? [],
    sharingPausedAt,
    mealCount: rawMeals.length,
    lastMealAt: rawMeals[0]?.logged_at,
    timezone: c.timezone ?? "Asia/Kolkata",
    remindersEnabled: c.reminders_enabled ?? false,
    reminderTimes: Array.isArray(c.reminder_times) ? c.reminder_times : ["08:00", "12:00", "19:00"],
    dateOfBirth: c.date_of_birth ?? undefined,
    metabolicEquationSex: c.metabolic_equation_sex ?? undefined,
    activityLevel: c.activity_level ?? undefined,
    resistanceTrainingStatus: c.resistance_training_status ?? undefined,
    dailyMovementLevel: c.daily_movement_level ?? undefined,
    weeklyModerateActivity: c.weekly_moderate_activity ?? undefined,
    strengthExerciseFrequency: c.strength_exercise_frequency ?? undefined,
    derivedActivityLevel: c.derived_activity_level ?? undefined,
    activityProfileMigrated: c.activity_profile_migrated ?? false,
    preferredUnits: c.preferred_units ?? undefined,
    nutritionGoals: c.nutrition_goals ?? [],
    targetWeightKg: c.target_weight_kg ?? undefined,
    goals: (c.goals ?? []).map((g: any) => ({
      id: g.id,
      goalType: g.goal_type,
      title: g.title,
      description: g.description,
      targetCaloriesMin: g.target_calories_min,
      targetCaloriesMax: g.target_calories_max,
      targetProteinG: g.target_protein_g,
      targetMealsPerDay: g.target_meals_per_day,
      status: g.status,
    })),
  };

  // NOTE: the names below must line up with the promise order in the
  // array. They did not once before: the reactions lookup was inserted in
  // the middle of what had been a two-promise array without renaming, so
  // `signedImageUrls` silently held the reactions map and every meal photo
  // came back undefined. `any`-typed rows meant neither indexing mistake
  // was a type error. See adults-meal-mapping.test.ts.
  const [corrections, myReactions, signedImageUrls] = await Promise.all([
    fetchHumanCorrectionsByMealLogId(rawMeals.map((m: any) => m.id)),
    // Which meals this caregiver already reacted to — drives the meal
    // card's 👍/🎉/❤️ selected state. Service client: meal_reactions is
    // RLS-locked to server code only (migration 0055). Tolerates the
    // table not existing yet (pre-migration deploys) by returning {}.
    (async (): Promise<Record<string, string>> => {
      if (rawMeals.length === 0) return {};
      const { data } = await createServiceClient()
        .from("meal_reactions")
        .select("meal_log_id, emoji")
        .eq("reactor_profile_id", user.id)
        .in("meal_log_id", rawMeals.map((m: any) => m.id));
      return Object.fromEntries((data ?? []).map((r: any) => [r.meal_log_id, r.emoji]));
    })(),
    // meal-photos is a private bucket (see
    // supabase/migrations/0040_private_meal_photos.sql) — resolve each
    // stored path/legacy-URL to a short-lived signed URL server-side with
    // the service-role client, rather than exposing the raw storage path
    // or relying on public bucket access.
    resolveSignedMealPhotoUrls(createServiceClient(), rawMeals.map((m: any) => m.image_url)),
  ]);

  const meals: AdultsMealLog[] = rawMeals.map((m: any, i: number) => ({
    id: m.id,
    contactId: m.adults_contact_id,
    mealType: m.meal_type,
    loggedAt: m.logged_at,
    foods: m.foods ?? [],
    totalCaloriesMin: m.total_calories_min ?? 0,
    totalCaloriesMax: m.total_calories_max ?? 0,
    totalProteinMin: m.total_protein_min ?? 0,
    totalProteinMax: m.total_protein_max ?? 0,
    totalCarbsMin: m.total_carbs_min ?? 0,
    totalCarbsMax: m.total_carbs_max ?? 0,
    totalFatMin: m.total_fat_min ?? 0,
    totalFatMax: m.total_fat_max ?? 0,
    totalFiberMin: m.total_fiber_min ?? 0,
    totalFiberMax: m.total_fiber_max ?? 0,
    aiSummary: m.ai_summary,
    imageUrl: signedImageUrls[i],
    coachingSuggestion: m.coaching_suggestion ?? undefined,
    myReaction: myReactions[m.id],
    humanCorrection: corrections[m.id],
  }));

  return { contact, meals };
}

export async function addContact(formData: {
  workspaceId: string;
  fullName: string;
  whatsappNumber: string;
  relationship?: string;
  relationshipType?: "self" | "family_caregiver";
  age?: number;
  gender?: string;
  weightKg?: number;
  heightCm?: number;
  healthNotes?: string;
  timezone?: string;
  remindersEnabled?: boolean;
  reminderTimes?: string[];
  /** Food Balance Score profile fields (see
   * supabase/migrations/0027_food_balance_score.sql) — replaces the old
   * adults_contact_goals checklist entirely; protein/calorie targets shown
   * on the dashboard are now computed from these via @nutriai/health-scoring
   * instead of being typed in by hand. */
  nutritionGoals?: string[];
  dateOfBirth?: string;
  metabolicEquationSex?: string;
  dailyMovementLevel?: string;
  weeklyModerateActivity?: string;
  strengthExerciseFrequency?: string;
  targetWeightKg?: number;
}): Promise<{ contactId: string; error?: undefined } | { contactId?: undefined; error: string }> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");

  // A "self" plan workspace only ever has exactly one contact — the
  // caregiver's own tracked profile — so relationship_type is forced to
  // "self" here regardless of what the client sends, rather than trusting
  // AddContactModal to have picked "Myself" correctly (or at all, if the
  // relationship field is hidden client-side for this plan). Fetched
  // independently of the FAMILY_LIMIT_ENFORCEMENT_ENABLED block below,
  // since that flag gates limit enforcement, not this correctness check.
  const { data: workspaceForPlan } = await supabase
    .from("workspaces")
    .select("plan")
    .eq("id", formData.workspaceId)
    .single();
  const isSelfPlanWorkspace = workspaceForPlan?.plan === "self";

  // Fast, friendly pre-check. Not authoritative on its own — the DB trigger
  // (enforce_family_member_limit, see supabase/migrations/0002_account_limits.sql
  // and 0003_purchasable_capacity.sql) is the source of truth, runs
  // unconditionally regardless of FAMILY_LIMIT_ENFORCEMENT_ENABLED, and is
  // safe under concurrent requests via an advisory lock. This block only
  // avoids a round-trip + raw Postgres error in the common (non-racing)
  // case, and can be turned off via the flag without weakening the actual
  // server-authoritative limit.
  if (FAMILY_LIMIT_ENFORCEMENT_ENABLED) {
    const monthStart = startOfCalendarMonthUTC(now()).toISOString();
    // extra_capacity is read via the service-role client, not the
    // RLS-bound `supabase` client above — the "workspaces: member access"
    // RLS policy requires a workspace_members row that workspace creation
    // never inserts for the owner, so this select would otherwise always
    // return no row and silently default extra_capacity to 0, blocking
    // purchased-capacity customers at the base limit regardless of what
    // they actually paid for. This value isn't user-sensitive, so bypassing
    // RLS here (same pattern as getOrCreateAdultsWorkspace) is safe.
    const { createClient: createServiceClient } = await import("@supabase/supabase-js");
    const admin = createServiceClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );
    const [{ count: activeCount }, { count: monthCount }, { data: workspace }] = await Promise.all([
      supabase
        .from("adults_contacts")
        .select("id", { count: "exact", head: true })
        .eq("workspace_id", formData.workspaceId)
        .is("deleted_at", null),
      supabase
        .from("adults_contacts")
        .select("id", { count: "exact", head: true })
        .eq("workspace_id", formData.workspaceId)
        .gte("created_at", monthStart),
      admin
        .from("workspaces")
        .select("extra_capacity, plan")
        .eq("id", formData.workspaceId)
        .single(),
    ]);

    // Self-tracking workspaces (workspaces.plan = 'self', see migration
    // 0010) include 1 person by default instead of the family plan's 2 —
    // must match the base_limit branch in enforce_family_member_limit
    // exactly, or the friendly pre-check message and the DB trigger's
    // actual enforcement would disagree.
    const basePeopleIncluded = workspace?.plan === "self" ? SELF_TRACKING_LIMIT : FAMILY_MEMBER_LIMIT;
    const limit = effectiveFamilyLimit(workspace?.extra_capacity ?? 0, basePeopleIncluded);
    if ((activeCount ?? 0) >= limit) {
      return { error: familyLimitReachedMessage(limit) };
    }
    // Removing a family member frees an active slot but does not refund this
    // month's add quota — a new add is only allowed once the calendar month
    // rolls over. See supabase/migrations/0004_soft_delete_and_monthly_quota.sql.
    if ((monthCount ?? 0) >= limit) {
      return { error: familyMonthlyQuotaReachedMessage(limit) };
    }
  }

  // Server-authoritative: block adding new family members once the trial
  // (or a paid period) has lapsed, regardless of what the UI shows.
  const entitlement = await getEntitlementSnapshot(formData.workspaceId, "adults");
  if (entitlement.isReadOnly) {
    return { error: "Your Family trial has ended. Subscribe to add more family members." };
  }

  // A number already registered as a gym client (or another adults contact)
  // can't be added again — the WhatsApp bot resolves a number to exactly one
  // entity, and a shared number previously caused the conversation lock to
  // get stuck permanently (see src/lib/whatsapp/conversation-handler.ts).
  const existingContact = await findContactByWhatsappNumber(formData.whatsappNumber);
  if (existingContact) {
    return {
      error:
        existingContact.contactType === "gym"
          ? "This WhatsApp number is already registered as a coaching client."
          : "This WhatsApp number is already registered as a family member.",
    };
  }

  const { data: contact, error } = await supabase
    .from("adults_contacts")
    .insert({
      workspace_id: formData.workspaceId,
      caregiver_id: user.id,
      full_name: formData.fullName,
      whatsapp_number: formData.whatsappNumber,
      relationship: isSelfPlanWorkspace ? null : formData.relationship || null,
      relationship_type: isSelfPlanWorkspace ? "self" : formData.relationshipType ?? "family_caregiver",
      age: formData.age || null,
      gender: formData.gender || null,
      weight_kg: formData.weightKg || null,
      height_cm: formData.heightCm || null,
      health_notes: formData.healthNotes || null,
      invite_sent_at: new Date().toISOString(),
      ...(formData.timezone ? { timezone: formData.timezone } : {}),
      reminders_enabled: formData.remindersEnabled ?? false,
      ...(formData.reminderTimes ? { reminder_times: formData.reminderTimes } : {}),
      nutrition_goals: formData.nutritionGoals ?? [],
      date_of_birth: formData.dateOfBirth || null,
      metabolic_equation_sex: formData.metabolicEquationSex || null,
      daily_movement_level: formData.dailyMovementLevel || null,
      weekly_moderate_activity: formData.weeklyModerateActivity || null,
      strength_exercise_frequency: formData.strengthExerciseFrequency || null,
      derived_activity_level:
        formData.dailyMovementLevel && formData.weeklyModerateActivity
          ? deriveActivityLevel({ dailyMovementLevel: formData.dailyMovementLevel as DailyMovementLevel, weeklyModerateActivity: formData.weeklyModerateActivity as WeeklyModerateActivity })
          : null,
      target_weight_kg: formData.targetWeightKg || null,
    })
    .select("id")
    .single();

  if (error?.message?.includes("FAMILY_MEMBER_LIMIT_REACHED")) {
    return { error: FAMILY_LIMIT_REACHED_MESSAGE };
  }
  if (error?.message?.includes("FAMILY_MEMBER_MONTHLY_QUOTA_REACHED")) {
    return { error: FAMILY_MONTHLY_QUOTA_REACHED_MESSAGE };
  }
  if (error || !contact) throw new Error(error?.message ?? "Failed to add contact");

  if (formData.dailyMovementLevel || formData.weeklyModerateActivity || formData.strengthExerciseFrequency) {
    trackActivityProfileEvent("activity_profile_saved", {
      module: "adults",
      dailyMovementLevel: formData.dailyMovementLevel,
      weeklyModerateActivity: formData.weeklyModerateActivity,
      strengthExerciseFrequency: formData.strengthExerciseFrequency,
      derivedActivityLevel:
        formData.dailyMovementLevel && formData.weeklyModerateActivity
          ? deriveActivityLevel({ dailyMovementLevel: formData.dailyMovementLevel as DailyMovementLevel, weeklyModerateActivity: formData.weeklyModerateActivity as WeeklyModerateActivity })
          : undefined,
    });
  }

  // Starts the Family trial on first successful add; a no-op for every
  // subsequent contact (see startTrialIfNeeded — idempotent per workspace).
  await startTrialIfNeeded(formData.workspaceId, user.id, "adults");

  // No automatic WhatsApp send here — the caregiver sends the invite
  // themselves (see AddContactModal's "Send invite via WhatsApp" button,
  // which opens a wa.me link from the caregiver's own number). An automatic
  // bot-sent message only works within Meta's 24-hour customer-service
  // window (i.e. the contact already messaged the bot recently) and is
  // silently rejected outside it — sending it unconditionally here produced
  // a surprise, unrequested WhatsApp message whenever that window happened
  // to be open. sendContactInvite still exists for the explicit manual
  // resendContactInvite path.

  return { contactId: contact.id };
}

/** Self-tracking onboarding: creates the signed-up user's own tracked
 * profile (relationship_type "self") on the workspace they already own —
 * reuses the exact same insert/limit/trial/invite path as addContact
 * rather than a parallel system, per the self-tracking design principle. */
export async function addSelfContact(
  workspaceId: string,
  fullName: string,
  whatsappNumber: string
): Promise<{ contactId: string; error?: undefined } | { contactId?: undefined; error: string }> {
  // Mark the workspace as self-plan BEFORE the add, so the pre-check and
  // the DB trigger both see basePeopleIncluded=1 for this very insert (see
  // migration 0010) rather than the default family base of 2.
  const { createClient: createServiceClient } = await import("@supabase/supabase-js");
  const admin = createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
  await admin.from("workspaces").update({ plan: "self" }).eq("id", workspaceId);

  return addContact({ workspaceId, fullName, whatsappNumber, relationshipType: "self" });
}

// Meta requires the FIRST message to someone who hasn't messaged your
// business number yet to be a pre-approved template — free-form text is
// rejected for that case in both test and production WhatsApp Business
// Accounts. See WHATSAPP_INVITE_TEMPLATE_NAME in .env.example for the
// template this expects (2 body params: first name, caregiver name) and
// its suggested approval-request body text. Shared by addContact (initial
// invite, failure swallowed there) and resendContactInvite (manual resend,
// failure surfaced to the UI there) — this function itself always throws
// on failure; each caller decides whether to swallow or propagate it.
async function sendContactInvite(
  supabase: Awaited<ReturnType<typeof createClient>>,
  userId: string,
  contactFullName: string,
  whatsappNumber: string
): Promise<void> {
  const { data: profile } = await supabase.from("profiles").select("full_name").eq("id", userId).single();
  // profiles.full_name sometimes ends up populated from the raw auth email
  // (which for the adults product is "+nutriai-adults"-scoped, see
  // scopedEmail in src/lib/auth.ts) rather than a real name — never let
  // that leak into an outbound WhatsApp message.
  const rawName = profile?.full_name ?? "";
  const caregiverName = rawName && !/[@+]/.test(rawName) ? rawName : "Your family member";
  const firstName = contactFullName.split(" ")[0];
  const templateName = process.env.WHATSAPP_INVITE_TEMPLATE_NAME;

  try {
    if (templateName) {
      const { sendTemplateMessage } = await import("@/lib/whatsapp/client");
      await sendTemplateMessage(
        whatsappNumber,
        templateName,
        process.env.WHATSAPP_INVITE_TEMPLATE_LANGUAGE ?? "en_US",
        [firstName, caregiverName]
      );
    } else {
      // No approved template configured yet — best-effort free-form send,
      // which Meta will reject for a genuinely new contact. Kept as a
      // fallback for dev numbers that have already messaged the bot once.
      const { sendTextMessage } = await import("@/lib/whatsapp/client");
      await sendTextMessage(
        whatsappNumber,
        `Hi ${firstName}! 👋\n\n${caregiverName} has set up Tistra Health to help keep an eye on your nutrition.\n\nAll you need to do is send me a photo or describe what you eat — right here on WhatsApp. I'll keep track for you!\n\nWhenever you're ready, just send me a photo of your next meal 😊`
      );
    }
  } catch (err) {
    console.error("[sendContactInvite] WhatsApp invite send failed:", err instanceof Error ? err.message : err);
    throw err;
  }
}

/** Edit an existing contact's name and profile details. These fields also
 * drive the default protein recommendation (see
 * src/lib/nutrition/protein-recommendation.ts) when no goal is manually set,
 * so keeping them current directly improves that suggestion. */
export async function updateContact(
  contactId: string,
  formData: {
    fullName: string;
    relationship?: string;
    /** Lets an existing contact be marked as the account holder's own
     * tracked profile after the fact. Without this, a contact created
     * without picking "Myself" could never become one — and the dashboard
     * would keep offering to send them an invite link to their own number,
     * which WhatsApp cannot deliver. */
    relationshipType?: "self" | "family_caregiver";
    age?: number;
    gender?: string;
    weightKg?: number;
    heightCm?: number;
    healthNotes?: string;
    timezone?: string;
    remindersEnabled?: boolean;
    reminderTimes?: string[];
    /** Food Balance Score profile fields — see addContact's own comment on
     * these; replaces the old adults_contact_goals-based upsertContactGoal
     * entirely (targets are now computed, not typed in). */
    nutritionGoals?: string[];
    dateOfBirth?: string;
    metabolicEquationSex?: string;
    dailyMovementLevel?: string;
    weeklyModerateActivity?: string;
    strengthExerciseFrequency?: string;
    targetWeightKg?: number;
  }
): Promise<{ error?: string }> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");

  // "self" is one per workspace. Enforced here rather than in the modal:
  // the client doesn't know the other contacts, and this is the invariant
  // the dashboard's self/invite branching depends on.
  if (formData.relationshipType === "self") {
    const { data: target } = await supabase
      .from("adults_contacts")
      .select("workspace_id, relationship_type")
      .eq("id", contactId)
      .maybeSingle();
    if (target?.workspace_id) {
      const { data: clash } = await supabase
        .from("adults_contacts")
        .select("id, full_name")
        .eq("workspace_id", target.workspace_id)
        .eq("relationship_type", "self")
        .is("deleted_at", null)
        .neq("id", contactId)
        .maybeSingle();
      if (clash) {
        return { error: `${clash.full_name} is already set as you. Change that first.` };
      }
    }
    // Your own profile ignores "Pause sharing" (there's nobody to hide
    // from), so someone who has paused can't be turned into you.
    const pauses = await fetchSharingPauses(createServiceClient(), [{ id: contactId, relationship_type: target?.relationship_type }]);
    if (pauses[contactId]) return { error: "This person has paused sharing, so they can't be set as you." };
  }

  const { error } = await supabase
    .from("adults_contacts")
    .update({
      full_name: formData.fullName,
      // A self contact never carries a free-text relationship — "self"
      // lives in relationship_type instead (same rule as addContact).
      relationship: formData.relationshipType === "self" ? null : formData.relationship || null,
      ...(formData.relationshipType ? { relationship_type: formData.relationshipType } : {}),
      age: formData.age || null,
      gender: formData.gender || null,
      weight_kg: formData.weightKg || null,
      height_cm: formData.heightCm || null,
      health_notes: formData.healthNotes || null,
      ...(formData.timezone ? { timezone: formData.timezone } : {}),
      ...(formData.remindersEnabled !== undefined ? { reminders_enabled: formData.remindersEnabled } : {}),
      ...(formData.reminderTimes ? { reminder_times: formData.reminderTimes } : {}),
      nutrition_goals: formData.nutritionGoals ?? [],
      date_of_birth: formData.dateOfBirth || null,
      metabolic_equation_sex: formData.metabolicEquationSex || null,
      daily_movement_level: formData.dailyMovementLevel || null,
      weekly_moderate_activity: formData.weeklyModerateActivity || null,
      strength_exercise_frequency: formData.strengthExerciseFrequency || null,
      derived_activity_level:
        formData.dailyMovementLevel && formData.weeklyModerateActivity
          ? deriveActivityLevel({ dailyMovementLevel: formData.dailyMovementLevel as DailyMovementLevel, weeklyModerateActivity: formData.weeklyModerateActivity as WeeklyModerateActivity })
          : null,
      // A direct edit always supersedes any earlier migrated approximation
      // — this contact now has a real, directly-answered activity profile.
      activity_profile_migrated: false,
      target_weight_kg: formData.targetWeightKg || null,
    })
    .eq("id", contactId)
    .eq("caregiver_id", user.id);

  if (error) return { error: error.message };

  if (formData.dailyMovementLevel || formData.weeklyModerateActivity || formData.strengthExerciseFrequency) {
    trackActivityProfileEvent("activity_profile_saved", {
      module: "adults",
      dailyMovementLevel: formData.dailyMovementLevel,
      weeklyModerateActivity: formData.weeklyModerateActivity,
      strengthExerciseFrequency: formData.strengthExerciseFrequency,
      derivedActivityLevel:
        formData.dailyMovementLevel && formData.weeklyModerateActivity
          ? deriveActivityLevel({ dailyMovementLevel: formData.dailyMovementLevel as DailyMovementLevel, weeklyModerateActivity: formData.weeklyModerateActivity as WeeklyModerateActivity })
          : undefined,
    });
  }

  return {};
}

/** Saves the "Food preferences" editor's choices — an explicit user
 * statement always outranks anything inferred from logged meals (see
 * @/lib/dietary-profile's applyExplicitPreferences). Only the fields the
 * caller actually passed are changed, so partial saves from the editor
 * never clear unrelated preferences. */
export async function updateFoodPreferences(
  contactId: string,
  selections: import("@/lib/dietary-profile").FoodPreferenceSelections
): Promise<{ error?: string }> {
  const { applyExplicitPreferences, DEFAULT_DIETARY_PROFILE } = await import("@/lib/dietary-profile");
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");

  const { data: contactRow, error: readError } = await supabase
    .from("adults_contacts")
    .select("dietary_profile")
    .eq("id", contactId)
    .eq("caregiver_id", user.id)
    .single();
  if (readError || !contactRow) return { error: readError?.message ?? "Contact not found" };

  const currentProfile = { ...DEFAULT_DIETARY_PROFILE, ...(contactRow.dietary_profile ?? {}) };
  const nextProfile = applyExplicitPreferences(currentProfile, selections);

  const { error } = await supabase
    .from("adults_contacts")
    .update({ dietary_profile: nextProfile })
    .eq("id", contactId)
    .eq("caregiver_id", user.id);

  if (error) return { error: error.message };
  return {};
}

/** Family-loop reaction: caregiver taps 👍/🎉/❤️ on a meal card and the
 * contact gets a WhatsApp line ("Manan saw your lunch and sent you a 🎉").
 * The retention thesis: for most contacts the reward for logging is being
 * seen by family, not macros — this closes that loop.
 *
 * Send-once rule: only the FIRST reaction on a meal triggers WhatsApp;
 * changing the emoji later updates the stored reaction silently, so
 * toggling can never spam the contact. Delivery is best-effort — a send
 * outside the contact's 24h WhatsApp session window fails quietly (Meta
 * rejects free-form there), which is acceptable: reactions to *fresh*
 * meals, the moment that matters, always have an open window because the
 * contact just messaged the bot. */
export async function reactToMeal(
  contactId: string,
  mealLogId: string,
  emoji: "👍" | "🎉" | "❤️"
): Promise<{ error?: string; emoji?: string }> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");

  // Ownership check through the RLS-scoped user client, same pattern as
  // updateFoodPreferences: only this caregiver's own contact resolves.
  const { data: contact, error: contactError } = await supabase
    .from("adults_contacts")
    .select("id, full_name, whatsapp_number, relationship_type")
    .eq("id", contactId)
    .eq("caregiver_id", user.id)
    .single();
  if (contactError || !contact) return { error: "Contact not found" };

  const { data: meal, error: mealError } = await supabase
    .from("meal_logs")
    .select("id, meal_type, adults_contact_id, logged_at")
    .eq("id", mealLogId)
    .eq("adults_contact_id", contactId)
    .single();
  if (mealError || !meal) return { error: "Meal not found" };

  const admin = createServiceClient();
  // A meal hidden by "Pause sharing" isn't there, as far as they can tell.
  const pauses = await fetchSharingPauses(admin, [contact]);
  if (isHiddenByPause(meal.logged_at, pauses[contactId])) return { error: "Meal not found" };
  const { error: insertError } = await admin
    .from("meal_reactions")
    .insert({ meal_log_id: mealLogId, reactor_profile_id: user.id, emoji });

  if (insertError) {
    // Unique violation = this caregiver already reacted to this meal —
    // update the emoji, but never resend WhatsApp (the send-once rule).
    if (insertError.code === "23505") {
      await admin
        .from("meal_reactions")
        .update({ emoji, updated_at: new Date().toISOString() })
        .eq("meal_log_id", mealLogId)
        .eq("reactor_profile_id", user.id);
      return { emoji };
    }
    return { error: insertError.message };
  }

  // First reaction on this meal — send the WhatsApp line, best-effort.
  try {
    const { data: profile } = await supabase.from("profiles").select("full_name").eq("id", user.id).maybeSingle();
    const rawName = profile?.full_name ?? "";
    const caregiverName = rawName && !/[@+]/.test(rawName) ? rawName.split(" ")[0] : "Your family member";
    const { buildReactionMessage } = await import("@/lib/whatsapp/reaction-message");
    const { sendTextMessage } = await import("@/lib/whatsapp/client");
    const mealLabel = (meal.meal_type && meal.meal_type !== "other" ? meal.meal_type : "meal").toLowerCase();
    await sendTextMessage(contact.whatsapp_number, buildReactionMessage({ caregiverName, mealLabel, emoji }));
    await admin
      .from("meal_reactions")
      .update({ whatsapp_delivered: true })
      .eq("meal_log_id", mealLogId)
      .eq("reactor_profile_id", user.id);
  } catch (err) {
    // Most commonly the 24h window being closed on an older meal — the
    // reaction is still recorded; nothing user-facing to surface.
    console.error("[reactToMeal] WhatsApp send failed:", err instanceof Error ? err.message : err);
  }

  return { emoji };
}

export async function getFoodPreferences(contactId: string): Promise<import("@/lib/dietary-profile").DietaryProfile> {
  const { DEFAULT_DIETARY_PROFILE } = await import("@/lib/dietary-profile");
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");

  const { data: contactRow } = await supabase
    .from("adults_contacts")
    .select("dietary_profile")
    .eq("id", contactId)
    .eq("caregiver_id", user.id)
    .single();

  return { ...DEFAULT_DIETARY_PROFILE, ...(contactRow?.dietary_profile ?? {}) };
}

/** Records feedback on a Food Balance Recommendation's shown foods
 * ("Helpful", "I don't like this food", "Not available where I live",
 * etc. — see src/lib/food-balance/feedback.ts) so future recommendations
 * respect it. */
export async function recordFoodSuggestionFeedback(
  contactId: string,
  feedback: import("@/lib/food-balance/feedback").RecommendationFeedback,
  foodIds: string[]
): Promise<{ error?: string }> {
  const { applyRecommendationFeedback } = await import("@/lib/food-balance/feedback");
  const { DEFAULT_DIETARY_PROFILE } = await import("@/lib/dietary-profile");
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");

  const { data: contactRow, error: readError } = await supabase
    .from("adults_contacts")
    .select("dietary_profile")
    .eq("id", contactId)
    .eq("caregiver_id", user.id)
    .single();
  if (readError || !contactRow) return { error: readError?.message ?? "Contact not found" };

  const currentProfile = { ...DEFAULT_DIETARY_PROFILE, ...(contactRow.dietary_profile ?? {}) };
  const nextProfile = applyRecommendationFeedback(currentProfile, feedback, foodIds);

  const { error } = await supabase
    .from("adults_contacts")
    .update({ dietary_profile: nextProfile })
    .eq("id", contactId)
    .eq("caregiver_id", user.id);

  if (error) return { error: error.message };
  return {};
}

/** Manually resend the WhatsApp invite to an existing family member —
 * e.g. if they never received or missed the original invite. Does not
 * create a new contact or affect the monthly add quota. */
export async function resendContactInvite(contactId: string): Promise<void> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");

  const { data: contact } = await supabase
    .from("adults_contacts")
    .select("full_name, whatsapp_number")
    .eq("id", contactId)
    .eq("caregiver_id", user.id)
    .single();

  if (!contact) throw new Error("Contact not found");

  await sendContactInvite(supabase, user.id, contact.full_name, contact.whatsapp_number);
  await supabase.from("adults_contacts").update({ invite_sent_at: now().toISOString() }).eq("id", contactId);
}

// -----------------------------------------------------------------------
// WhatsApp-first invites (see src/lib/invites) — the caregiver shares a
// wa.me link themselves rather than the bot sending the first message,
// which needs neither an approved template nor business verification.
// sendContactInvite above remains as a best-effort supplementary channel
// (harmless if it fails) but is no longer the primary onboarding path.
// -----------------------------------------------------------------------

/** Gets the family member's existing pending/claimed invite, or creates a
 * fresh one if none exists (or the last one expired/was revoked). */
export async function getOrCreateFamilyInvite(contactId: string): Promise<InviteSummary | { error: string }> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: "Your session has expired. Please sign in again." };

  const { data: contact } = await supabase
    .from("adults_contacts")
    .select("id, workspace_id, full_name")
    .eq("id", contactId)
    .eq("caregiver_id", user.id)
    .single();
  if (!contact) return { error: "Contact not found" };

  return withInviteErrorHandling(async () => {
    const admin = createServiceClient();
    const existing = await findLatestInvite(admin, { workspaceId: contact.workspace_id, inviteType: "family", targetProfileId: contactId });
    const invite = await getOrCreateInvite(
      admin,
      { workspaceId: contact.workspace_id, inviteType: "family", targetProfileId: contactId },
      { inviteType: "family", createdByUserId: user.id, workspaceId: contact.workspace_id, targetProfileId: contactId }
    );
    if (!existing || existing.id !== invite.id) trackInviteEvent("invite_created", { inviteType: "family", contactId });
    return toInviteSummary(invite, contact.full_name.split(" ")[0]);
  });
}

export async function regenerateFamilyInvite(contactId: string): Promise<InviteSummary | { error: string }> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: "Your session has expired. Please sign in again." };

  const { data: contact } = await supabase
    .from("adults_contacts")
    .select("id, workspace_id, full_name")
    .eq("id", contactId)
    .eq("caregiver_id", user.id)
    .single();
  if (!contact) return { error: "Contact not found" };

  return withInviteErrorHandling(async () => {
    const admin = createServiceClient();
    const current = await findLatestInvite(admin, { workspaceId: contact.workspace_id, inviteType: "family", targetProfileId: contactId });
    if (!current) return { error: "No invite to regenerate" };

    const fresh = await regenerateInvite(admin, current);
    trackInviteEvent("invite_regenerated", { inviteType: "family", contactId });
    return toInviteSummary(fresh, contact.full_name.split(" ")[0]);
  });
}

export async function revokeFamilyInvite(contactId: string): Promise<{ ok: true } | { error: string }> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: "Your session has expired. Please sign in again." };

  const { data: contact } = await supabase
    .from("adults_contacts")
    .select("id, workspace_id")
    .eq("id", contactId)
    .eq("caregiver_id", user.id)
    .single();
  if (!contact) return { error: "Contact not found" };

  return withInviteErrorHandling(async () => {
    const admin = createServiceClient();
    const current = await findLatestInvite(admin, { workspaceId: contact.workspace_id, inviteType: "family", targetProfileId: contactId });
    if (!current) return { error: "No invite to revoke" };

    await revokeInvite(admin, current.id);
    trackInviteEvent("invite_revoked", { inviteType: "family", contactId });
    return { ok: true } as const;
  });
}

/** Marks that the caregiver actually clicked "Send invite on WhatsApp" or
 * "Copy invite link" for this contact — see markInviteLinkOpened. Lets the
 * dashboard tell "just generated, nothing sent yet" apart from "already
 * sent, no action needed" on a later visit. */
export async function markFamilyInviteLinkOpened(contactId: string): Promise<{ ok: true } | { error: string }> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: "Your session has expired. Please sign in again." };

  const { data: contact } = await supabase
    .from("adults_contacts")
    .select("id, workspace_id")
    .eq("id", contactId)
    .eq("caregiver_id", user.id)
    .single();
  if (!contact) return { error: "Contact not found" };

  return withInviteErrorHandling(async () => {
    const admin = createServiceClient();
    const current = await findLatestInvite(admin, { workspaceId: contact.workspace_id, inviteType: "family", targetProfileId: contactId });
    if (current) await markInviteLinkOpened(admin, current.id);
    return { ok: true } as const;
  });
}

/** Self-tracking invite: unlike family/coach_client, there's no existing
 * adults_contacts row to attach this to — that row is only created once
 * the invite is claimed (see handleInviteClaim in conversation-handler.ts),
 * since asking someone to type their own WhatsApp number into a form
 * before messaging from that very number is redundant. */
export interface SelfDetails {
  fullName: string;
  age?: number;
  gender?: string;
  weightKg?: number;
  heightCm?: number;
  healthNotes?: string;
  /** Food Balance Score profile fields — see addContact's comment on these;
   * materialized into adults_contacts columns at claim time (see
   * handleInviteClaim in conversation-handler.ts), same as the rest of
   * SelfDetails. */
  nutritionGoals?: string[];
  dateOfBirth?: string;
  metabolicEquationSex?: string;
  dailyMovementLevel?: string;
  weeklyModerateActivity?: string;
  strengthExerciseFrequency?: string;
  targetWeightKg?: number;
}

/** Self-tracking's equivalent of addContact — but since there's no
 * adults_contacts row until the WhatsApp invite is actually claimed (no
 * phone number to key it on yet), these details are stashed in the
 * invite's metadata instead and only materialized into a real contact +
 * goal row at claim time (see handleInviteClaim in conversation-handler.ts).
 * The WhatsApp invite link is deliberately not generated until this has
 * been called at least once, so the bot always has real details to work
 * with rather than creating a bare, unconfigured self profile. */
export async function saveSelfDetailsAndCreateInvite(workspaceId: string, details: SelfDetails): Promise<InviteSummary | { error: string }> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: "Your session has expired. Please sign in again." };

  return withInviteErrorHandling(async () => {
    const admin = createServiceClient();
    const metadata = { ...details };
    const existing = await findLatestInvite(admin, { workspaceId, inviteType: "self", createdByUserId: user.id });

    if (existing && existing.status === "pending") {
      await updateInviteMetadata(admin, existing.id, metadata);
      const refreshed = await findLatestInvite(admin, { workspaceId, inviteType: "self", createdByUserId: user.id });
      return toInviteSummary(refreshed!);
    }

    const invite = await getOrCreateInvite(
      admin,
      { workspaceId, inviteType: "self", createdByUserId: user.id },
      { inviteType: "self", createdByUserId: user.id, workspaceId, metadata }
    );
    trackInviteEvent("invite_created", { inviteType: "self" });
    return toInviteSummary(invite);
  });
}

export async function getOrCreateSelfInvite(workspaceId: string, displayName?: string): Promise<InviteSummary | { error: string }> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: "Your session has expired. Please sign in again." };

  return withInviteErrorHandling(async () => {
    const admin = createServiceClient();
    const existing = await findLatestInvite(admin, { workspaceId, inviteType: "self", createdByUserId: user.id });
    const invite = await getOrCreateInvite(
      admin,
      { workspaceId, inviteType: "self", createdByUserId: user.id },
      { inviteType: "self", createdByUserId: user.id, workspaceId, metadata: displayName ? { fullName: displayName } : {} }
    );
    if (!existing || existing.id !== invite.id) trackInviteEvent("invite_created", { inviteType: "self" });
    return toInviteSummary(invite);
  });
}

export async function regenerateSelfInvite(workspaceId: string): Promise<InviteSummary | { error: string }> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: "Your session has expired. Please sign in again." };

  return withInviteErrorHandling(async () => {
    const admin = createServiceClient();
    const current = await findLatestInvite(admin, { workspaceId, inviteType: "self", createdByUserId: user.id });
    if (!current) return { error: "No invite to regenerate" };

    const fresh = await regenerateInvite(admin, current);
    trackInviteEvent("invite_regenerated", { inviteType: "self" });
    return toInviteSummary(fresh);
  });
}

/** See markFamilyInviteLinkOpened — self-invite equivalent. */
export async function markSelfInviteLinkOpened(workspaceId: string): Promise<{ ok: true } | { error: string }> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: "Your session has expired. Please sign in again." };

  return withInviteErrorHandling(async () => {
    const admin = createServiceClient();
    const current = await findLatestInvite(admin, { workspaceId, inviteType: "self", createdByUserId: user.id });
    if (current) await markInviteLinkOpened(admin, current.id);
    return { ok: true } as const;
  });
}

// -----------------------------------------------------------------------
// Temporary Access Codes — Beta-safe participant login fallback that
// doesn't depend on WhatsApp/SMS OTP delivery (see @/lib/end-user/otp's
// generateAccessCode). A family owner generates a one-time code here and
// shares it manually (usually over WhatsApp); the participant enters it
// on /my-progress, the exact same screen used for OTP.
// -----------------------------------------------------------------------

export interface AccessCodeResult {
  code: string;
  formattedCode: string;
  expiresAt: string;
  error?: undefined;
}

function formatAccessCode(code: string): string {
  // "482913" -> "482 913" (spec's display format) — only meaningful for
  // 6-digit codes; longer/shorter codes are left unspaced rather than
  // guessing a grouping.
  return code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code;
}

async function requireOwnedAdultsContact(contactId: string) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");

  const { data: contactRow } = await supabase
    .from("adults_contacts")
    .select("id, full_name, whatsapp_number")
    .eq("id", contactId)
    .eq("caregiver_id", user.id)
    .maybeSingle();
  if (!contactRow || !contactRow.whatsapp_number) return { user, contact: null };

  return {
    user,
    contact: {
      contactId: contactRow.id,
      contactType: "adults" as const,
      whatsappNumber: contactRow.whatsapp_number as string,
      fullName: contactRow.full_name as string,
    },
  };
}

export async function generateAccessCodeAction(contactId: string, ttlHours: 1 | 24 = 24): Promise<AccessCodeResult | { error: string }> {
  const { generateAccessCode } = await import("@/lib/end-user/otp");
  const { user, contact } = await requireOwnedAdultsContact(contactId);
  if (!contact) return { error: "Contact not found, or missing a WhatsApp number." };

  const { code, expiresAt } = await generateAccessCode(contact, user.id, "family_owner", ttlHours * 60 * 60 * 1000);
  return { code, formattedCode: formatAccessCode(code), expiresAt };
}

export async function regenerateAccessCodeAction(contactId: string, ttlHours: 1 | 24 = 24): Promise<AccessCodeResult | { error: string }> {
  const { regenerateAccessCode } = await import("@/lib/end-user/otp");
  const { user, contact } = await requireOwnedAdultsContact(contactId);
  if (!contact) return { error: "Contact not found, or missing a WhatsApp number." };

  const { code, expiresAt } = await regenerateAccessCode(contact, user.id, "family_owner", ttlHours * 60 * 60 * 1000);
  return { code, formattedCode: formatAccessCode(code), expiresAt };
}

export async function revokeAccessCodeAction(contactId: string): Promise<{ ok: boolean }> {
  const { revokeAccessCode } = await import("@/lib/end-user/otp");
  const { user, contact } = await requireOwnedAdultsContact(contactId);
  if (!contact) return { ok: false };

  await revokeAccessCode(contact, user.id);
  return { ok: true };
}
