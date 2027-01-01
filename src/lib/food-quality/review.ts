import type { SupabaseClient } from "@supabase/supabase-js";

import {
  DISCRETIONARY_TYPES,
  findAmbiguity,
  FOOD_QUALITY_CONFIG,
  FOOD_QUALITY_FRAMEWORK_VERSION,
  foodKey,
  NOT_SURE_OPTION,
  type FoodQualityActionResult,
  type FoodQualityMealDetail,
  type FoodQualityOverride,
  type FoodQualityPermissions,
  type GoalSetBy,
} from "@nutriai/dashboard-core";
import { isHiddenByPause, signMealPhotoBatch } from "@nutriai/nutrition-core";

import { guidanceSubjectColumn, loadContactFacts } from "@/lib/guidance/activation";
import type { GuidanceActor, GuidanceContactType } from "@/lib/guidance/authorization";
import { sharingPauseFor } from "@/lib/guidance/sharing";
import { subjectColumns } from "@/lib/nutrients/store";

import { foodQualityAvailable } from "./flags";
import { NOT_FOUND, UNAVAILABLE, WRITE_FAILED } from "./goals";
import { foodQualityAccess } from "./permissions";
import { classifyMeal, correctUnderOldFramework, loadPersonContext, type ClassifyResult } from "./record";
import { latestOverrides, loadMeal, loadOverrides, loadRuleRows, mealKcal, toAssessableFoods, type MealRow, type Subject } from "./store";
import { toMealDetail } from "./view";

// Answering the question about a meal, correcting a food, and remembering
// it for next time. The original classification and every correction are
// kept; what's remembered applies to this one person.

interface Who {
  contactId: string;
  contactType: GuidanceContactType;
  actor: GuidanceActor;
  now?: Date;
}

interface Opened {
  subject: Subject;
  timezone: string;
  role: GoalSetBy;
  permissions: FoodQualityPermissions;
  meal: MealRow;
}

export type MealResult = FoodQualityActionResult<{ meal: FoodQualityMealDetail }>;

/** The meal, if this caller may see it. One hidden by "Pause sharing" is not
 * found, exactly as on their screens. */
async function open(db: SupabaseClient, who: Who, mealId: unknown): Promise<Opened | typeof NOT_FOUND | typeof UNAVAILABLE> {
  const facts = await loadContactFacts(db, who.contactId, who.contactType);
  const access = facts ? foodQualityAccess(who.actor, facts, null) : null;
  if (!facts || !access || typeof mealId !== "string") return NOT_FOUND;
  if (!(await foodQualityAvailable(db, facts.caregiverId))) return UNAVAILABLE;
  const subject: Subject = { contactType: who.contactType, contactId: facts.contactId };
  const meal = await loadMeal(db, subject, mealId);
  if (!meal) return NOT_FOUND;
  const pausedAt = await sharingPauseFor(db, facts, who.actor.kind !== "caregiver");
  if (isHiddenByPause(meal.logged_at, pausedAt)) return NOT_FOUND;
  return { subject, timezone: facts.timezone, role: access.role, permissions: access.permissions, meal };
}

async function finish(db: SupabaseClient, o: Opened, result: ClassifyResult): Promise<MealResult> {
  if (!result.ok) return WRITE_FAILED;
  const meal = await loadMeal(db, o.subject, o.meal.id);
  if (!meal) return NOT_FOUND;
  const [photo] = await signMealPhotoBatch(db, [meal.image_url]);
  return { ok: true, meal: toMealDetail(meal, o.timezone, photo) };
}

const profileIdOf = (actor: GuidanceActor) => (actor.kind === "caregiver" ? actor.profileId : null);

/** Answers the question about a meal, or skips it with optionId "skip". */
export async function answerQuestion(db: SupabaseClient, params: Who & { mealId: unknown; optionId: unknown }): Promise<MealResult> {
  const o = await open(db, params, params.mealId);
  if ("ok" in o) return o;
  const analysis = o.meal.analysis;
  const question = analysis?.question_status === "open" ? analysis.question : null;
  if (!analysis || !question) return { ok: false, kind: "invalid", message: "There's nothing to answer about this meal any more." };
  const now = params.now ?? new Date();

  if (params.optionId === "skip") {
    const { error } = await db.from("food_quality_analyses").update({ question_status: "skipped", updated_at: now.toISOString() }).eq("meal_log_id", o.meal.id);
    return finish(db, o, error ? { ok: false } : { ok: true, quality: null as never, skipped: false });
  }
  const option = question.options.find((x) => x.id === params.optionId);
  if (!option) return { ok: false, kind: "invalid", message: "Choose one of the answers shown." };

  const answer = { questionId: question.id, componentKey: question.componentKey, optionId: option.id };
  const person = await loadPersonContext(db, o.subject, o.timezone, now);
  const result = await classifyMeal(db, {
    mealId: o.meal.id,
    subject: o.subject,
    foods: toAssessableFoods(o.meal.foods),
    totalKcal: mealKcal(o.meal),
    trigger: "answer",
    person,
    addAnswers: [answer],
    questionStatus: "answered",
    existing: analysis,
  });
  // Remembered only once the answer itself is saved. Losing this costs one
  // more question another day, so it doesn't fail the answer.
  if (result.ok && option.id !== NOT_SURE_OPTION.id) await learnFromAnswer(db, o, question.id, question.foodName, option.id, profileIdOf(params.actor), now);
  return finish(db, o, result);
}

/** Counts the same answer for the same food, and stops asking about it once
 * it has been given often enough. A different answer starts the count again:
 * this food varies. */
async function learnFromAnswer(db: SupabaseClient, o: Opened, questionId: string, foodName: string, optionId: string, profileId: string | null, now: Date): Promise<void> {
  const option = findAmbiguity(questionId)?.options.find((x) => x.id === optionId);
  if (!option) return;
  try {
    const key = foodKey(foodName);
    const existing = (await loadRuleRows(db, o.subject)).find((r) => r.food_key === key && r.question_id === questionId);
    const sameAnswer = existing?.option_id === optionId;
    const confirmations = sameAnswer ? existing!.confirmations + 1 : 1;
    const preparation = option.preparation?.[0];
    const fields = {
      category: option.outcome.category,
      discretionary_type: option.outcome.type ?? null,
      nova_group: option.outcome.nova,
      discretionary_share: option.outcome.share ?? null,
      preparation: preparation && preparation !== "unknown" ? preparation : null,
      option_id: optionId,
      confirmations,
      status: confirmations >= FOOD_QUALITY_CONFIG.clarification.answersBeforeRemembering ? "active" : "learning",
      set_by: o.role,
      set_by_profile_id: profileId,
      last_confirmed_at: now.toISOString(),
      updated_at: now.toISOString(),
    };
    const { error } = existing
      ? await db.from("food_quality_food_rules").update(fields).eq("id", existing.id)
      : await db.from("food_quality_food_rules").insert({ ...subjectColumns(o.subject), food_key: key, display_name: foodName, question_id: questionId, source: "answer", ...fields });
    if (error) console.error("[food-quality] answer not remembered:", error.code ?? "unknown");
  } catch (err) {
    console.error("[food-quality] answer not remembered:", err instanceof Error ? err.name : "unknown");
  }
}

const CORRECTABLE = ["WHOLE_FOOD", "TRADITIONAL_PREPARATION", "FUNCTIONAL_PROCESSED", "DISCRETIONARY", "MIXED"] as const;

/** Corrects how one food in a meal is classified. */
export async function correctFood(db: SupabaseClient, params: Who & { input: Record<string, unknown> }): Promise<MealResult> {
  const { input } = params;
  const o = await open(db, params, input.mealId);
  if ("ok" in o) return o;

  const category = CORRECTABLE.find((c) => c === input.category);
  const type = DISCRETIONARY_TYPES.find((t) => t.id === input.discretionaryType)?.id ?? null;
  const nova = [1, 2, 3, 4].find((n) => n === input.novaGroup) as 1 | 2 | 3 | 4 | undefined;
  const share = typeof input.discretionaryShare === "number" && input.discretionaryShare >= 0 && input.discretionaryShare <= 1 ? Math.round(input.discretionaryShare * 1000) / 1000 : null;
  if (!category) return { ok: false, kind: "invalid", message: "Choose what kind of food this is." };
  if (category === "MIXED" && share == null) return { ok: false, kind: "invalid", message: "Choose how much of it counts." };

  const now = params.now ?? new Date();
  const person = await loadPersonContext(db, o.subject, o.timezone, now);
  const foods = toAssessableFoods(o.meal.foods);
  const meal = { mealId: o.meal.id, subject: o.subject, foods, totalKcal: mealKcal(o.meal), person };

  // A meal with no classification gets one first, so there's an original to
  // correct.
  if (!o.meal.analysis) {
    if (!(await classifyMeal(db, { ...meal, trigger: "backfill", existing: null, overrides: [] })).ok) return WRITE_FAILED;
    o.meal = (await loadMeal(db, o.subject, o.meal.id)) ?? o.meal;
  }
  const analysis = o.meal.analysis;
  if (!analysis) return WRITE_FAILED;
  const component = analysis.components.find((c) => c.key === input.componentKey);
  if (!component) return { ok: false, kind: "invalid", message: "That food isn't in this meal any more." };

  const previous = await loadOverrides(db, o.subject, o.meal.id);
  if (o.role === "person" && previous.some((p) => p.component_key === component.key && p.changed_by === "coach")) {
    return { ok: false, kind: "forbidden", message: "Your coach has already checked this one. Ask them if it doesn't look right." };
  }

  const override: FoodQualityOverride = {
    componentKey: component.key,
    category,
    discretionaryType: category === "DISCRETIONARY" || category === "MIXED" ? (type ?? component.discretionaryType ?? "other") : null,
    novaGroup: nova ?? component.novaGroup,
    discretionaryShare: category === "MIXED" ? share : null,
    by: o.role === "coach" ? "coach" : "person",
  };
  const reason = typeof input.reason === "string" && input.reason.trim() ? input.reason.trim().slice(0, 500) : null;
  const applyToFuture = input.applyToFuture === true;

  const { error } = await db.from("food_quality_overrides").insert({
    meal_log_id: o.meal.id,
    ...subjectColumns(o.subject),
    component_key: component.key,
    food_name: component.name,
    original: {
      category: component.category,
      discretionaryType: component.discretionaryType,
      novaGroup: component.novaGroup,
      discretionaryCalories: component.discretionaryCalories,
      unknownCalories: component.unknownCalories,
      source: component.source,
    },
    category: override.category,
    discretionary_type: override.discretionaryType,
    nova_group: override.novaGroup,
    discretionary_share: override.discretionaryShare,
    changed_by: o.role,
    changed_by_profile_id: profileIdOf(params.actor),
    reason,
    applies_to_future: applyToFuture,
    created_at: now.toISOString(),
  });
  if (error) {
    console.error("[food-quality] correction not saved:", error.code ?? "unknown");
    return WRITE_FAILED;
  }

  if (applyToFuture) await saveRule(db, o, component.name, override, input, profileIdOf(params.actor), now);

  const sameFramework = analysis.framework_version === FOOD_QUALITY_FRAMEWORK_VERSION;
  const result = sameFramework
    ? await classifyMeal(db, { ...meal, trigger: "override", existing: analysis, overrides: [override, ...latestOverrides(previous).filter((p) => p.componentKey !== override.componentKey)] })
    : await correctUnderOldFramework(db, o.meal.id, analysis, override);
  if (result.ok && o.role === "coach") await setReviewed(db, o.meal.id, profileIdOf(params.actor), now);
  return finish(db, o, result);
}

/** Remembers a correction for this food from now on, for this person. */
async function saveRule(db: SupabaseClient, o: Opened, name: string, d: FoodQualityOverride, input: Record<string, unknown>, profileId: string | null, now: Date): Promise<void> {
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 80) : null);
  const key = foodKey(name);
  const brand = text(input.brand);
  const variant = text(input.variant);
  const fields = {
    display_name: name,
    category: d.category,
    discretionary_type: d.discretionaryType,
    nova_group: d.novaGroup,
    discretionary_share: d.discretionaryShare,
    status: "active",
    source: "correction",
    set_by: o.role,
    set_by_profile_id: profileId,
    last_confirmed_at: now.toISOString(),
    updated_at: now.toISOString(),
  };
  try {
    const existing = (await loadRuleRows(db, o.subject)).filter((r) => r.food_key === key && (r.brand ?? null) === brand && (r.variant ?? null) === variant);
    // What was learnt from answers about this food gives way to it.
    for (const r of existing.slice(1)) await db.from("food_quality_food_rules").update({ status: "ended", updated_at: now.toISOString() }).eq("id", r.id);
    const { error } = existing[0]
      ? await db.from("food_quality_food_rules").update({ ...fields, preparation: null, question_id: null, option_id: null }).eq("id", existing[0].id)
      : await db.from("food_quality_food_rules").insert({ ...subjectColumns(o.subject), food_key: key, brand, variant, country: text(input.country), ...fields });
    if (error) console.error("[food-quality] food not remembered:", error.code ?? "unknown");
  } catch (err) {
    console.error("[food-quality] food not remembered:", err instanceof Error ? err.name : "unknown");
  }
}

async function setReviewed(db: SupabaseClient, mealId: string, profileId: string | null, now: Date) {
  return db.from("food_quality_analyses").update({ review_status: "reviewed", reviewed_by_profile_id: profileId, reviewed_at: now.toISOString() }).eq("meal_log_id", mealId);
}

/** A coach has looked at it and there's nothing to change. */
export async function markReviewed(db: SupabaseClient, params: Who & { mealId: unknown }): Promise<MealResult> {
  const o = await open(db, params, params.mealId);
  if ("ok" in o) return o;
  if (!o.permissions.review) return { ok: false, kind: "forbidden", message: "Only a coach can mark a classification as checked." };
  if (!o.meal.analysis) return { ok: false, kind: "invalid", message: "This meal hasn't been classified yet." };
  const { error } = await setReviewed(db, o.meal.id, profileIdOf(params.actor), params.now ?? new Date());
  return finish(db, o, error ? { ok: false } : { ok: true, quality: null as never, skipped: false });
}

/** Stops using a remembered food. Past meals keep their classification. */
export async function forgetFood(db: SupabaseClient, params: Who & { ruleId: unknown }): Promise<FoodQualityActionResult> {
  const facts = await loadContactFacts(db, params.contactId, params.contactType);
  const access = facts ? foodQualityAccess(params.actor, facts, null) : null;
  if (!facts || !access || typeof params.ruleId !== "string") return NOT_FOUND;
  if (!(await foodQualityAvailable(db, facts.caregiverId))) return UNAVAILABLE;
  const subject: Subject = { contactType: params.contactType, contactId: facts.contactId };
  const rule = (await loadRuleRows(db, subject)).find((r) => r.id === params.ruleId);
  if (!rule) return NOT_FOUND;
  if (access.role === "person" && rule.set_by === "coach") return { ok: false, kind: "forbidden", message: "Your coach set this one. Ask them if you'd like to change it." };
  const { error } = await db
    .from("food_quality_food_rules")
    .update({ status: "ended", updated_at: (params.now ?? new Date()).toISOString() })
    .eq("id", rule.id)
    .eq(guidanceSubjectColumn(subject.contactType), subject.contactId);
  return error ? WRITE_FAILED : { ok: true };
}
