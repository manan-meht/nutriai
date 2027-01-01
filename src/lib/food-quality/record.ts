import type { SupabaseClient } from "@supabase/supabase-js";

import {
  assessMeal,
  correctStoredMeal,
  currentGoal,
  FOOD_QUALITY_FRAMEWORK_VERSION,
  preparationCues,
  type AssessableFood,
  type FoodQualityAnswer,
  type FoodQualityOverride,
  type MealFoodQuality,
  type SavedFoodRule,
} from "@nutriai/dashboard-core";

import { loadContactFacts } from "@/lib/guidance/activation";
import { localDate } from "@/lib/guidance/daily-totals";
import { subjectColumns } from "@/lib/nutrients/store";

import { loadDailyCalorieGoal } from "./calorie-goal";
import { foodQualityAvailable, foodQualityRollout } from "./flags";
import { activeRules, ANALYSIS_COLUMNS, latestOverrides, loadGoals, loadMeals, loadOverrides, loadRuleRows, mealKcal, toAssessableFoods, toMealQuality, type AnalysisRow, type StoredFood, type Subject } from "./store";

// Where a saved meal gets its classification. Called after every meal save
// and edit, from every place that writes meal_logs. Deleting a meal deletes
// its classification through the foreign key.
//
// What the callers rely on:
//   - It never throws and never holds up the meal: the meal is already
//     saved. A failure leaves it with no classification, which every screen
//     shows as pending, never as zero.
//   - It's idempotent. One row per meal, and the same inputs are skipped, so
//     a repeated WhatsApp delivery counts once.
//   - It makes no model calls. The food model's labels arrive with the
//     nutrition analysis; the rest is the rules in dashboard-core.
//   - It logs error codes only, never foods or people.

export type ClassifyTrigger = "ingestion" | "correction" | "answer" | "override" | "reviewer_edit" | "backfill";

/** What's known about the person, loaded once for any number of meals. */
export interface PersonContext {
  rules: SavedFoodRule[];
  dailyCalorieGoal: number | null;
}

/** Whether meals are being classified for this person: the feature is
 * available to them, and tracking is on. */
export async function foodQualityActiveFor(db: SupabaseClient, subject: Subject): Promise<{ active: boolean; timezone: string }> {
  const off = { active: false, timezone: "Asia/Kolkata" };
  if (foodQualityRollout() === "off") return off;
  const facts = await loadContactFacts(db, subject.contactId, subject.contactType);
  if (!facts || !(await foodQualityAvailable(db, facts.caregiverId))) return off;
  return { active: currentGoal(await loadGoals(db, subject))?.enabled === true, timezone: facts.timezone };
}

export async function loadPersonContext(db: SupabaseClient, subject: Subject, timezone: string, now = new Date()): Promise<PersonContext> {
  const [rules, dailyCalorieGoal] = await Promise.all([loadRuleRows(db, subject), loadDailyCalorieGoal(db, subject, localDate(now.toISOString(), timezone))]);
  return { rules: activeRules(rules), dailyCalorieGoal };
}

/** djb2, as a hex string. Only has to notice a change. */
function hash(value: unknown): string {
  const s = JSON.stringify(value);
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return `${(h >>> 0).toString(16)}-${s.length}`;
}

export interface ClassifyInput {
  mealId: string;
  subject: Subject;
  foods: AssessableFood[];
  totalKcal: number;
  /** What the person wrote with the meal. Only the words about how it was
   * made are kept (preparationCues). Undefined keeps what's stored. */
  message?: string | null;
  trigger: ClassifyTrigger;
  person: PersonContext;
  /** Answers to add to those already given. */
  addAnswers?: FoodQualityAnswer[];
  questionStatus?: "answered" | "skipped";
  /** Already loaded by the caller. */
  existing?: AnalysisRow | null;
  overrides?: FoodQualityOverride[];
}

export type ClassifyResult = { ok: true; quality: MealFoodQuality; skipped: boolean } | { ok: false };

interface Built {
  row: Record<string, unknown>;
  quality: MealFoodQuality;
  /** Written once, with the first classification. */
  original: Record<string, unknown>;
  unchanged: boolean;
}

/** Works a meal's row out. Pure: reads and writes nothing. */
function buildRow(input: ClassifyInput, existing: AnalysisRow | null, overrides: FoodQualityOverride[]): Built {
  const answers = mergeAnswers(existing?.answers ?? [], input.addAnswers ?? []);
  const cues = input.message === undefined ? (existing?.said_cues ?? null) : (preparationCues(input.message) ?? existing?.said_cues ?? null);
  const inputHash = hash({ v: FOOD_QUALITY_FRAMEWORK_VERSION, foods: input.foods, kcal: input.totalKcal, cues, answers, overrides, rules: input.person.rules, goal: input.person.dailyCalorieGoal });

  const assessed = assessMeal({
    foods: input.foods,
    totalCalories: input.totalKcal,
    said: cues,
    answers,
    rules: input.person.rules,
    overrides,
    dailyCalorieGoal: input.person.dailyCalorieGoal,
  });

  // One question a meal. Once one has been asked, an edit may keep it open
  // or settle it, but never brings a different one.
  let question = assessed.question;
  let status: AnalysisRow["question_status"] = question ? "open" : "none";
  if (existing && existing.question_status !== "none") {
    const same = question && existing.question && question.id === existing.question.id && question.componentKey === existing.question.componentKey;
    status = input.questionStatus ?? (existing.question_status === "open" ? (same ? "open" : "answered") : existing.question_status);
    question = existing.question;
  }
  const quality: MealFoodQuality = { ...assessed, question: status === "open" ? question : null };

  return {
    quality,
    unchanged: existing?.input_hash === inputHash && !input.questionStatus,
    // The model's own labels beside the first result.
    original: { quality: { ...assessed, question: undefined }, labels: input.foods.map((f) => ({ name: f.name, label: f.ai ?? null })) },
    row: {
      framework_version: quality.frameworkVersion,
      classification: quality.classification,
      total_kcal: quality.totalCalories,
      discretionary_kcal: quality.discretionaryCalories,
      unknown_kcal: quality.unknownCalories,
      upf_kcal: quality.upfCalories,
      nova_unknown_kcal: quality.novaUnknownCalories,
      alcohol_kcal: quality.alcoholCalories,
      confidence: quality.confidence,
      source: quality.source,
      reason: quality.reason,
      components: quality.components,
      said_cues: cues,
      question,
      question_status: status,
      answers,
      review_status: reviewStatus(quality, existing, input.trigger),
      input_hash: inputHash,
      trigger: input.trigger,
      updated_at: new Date().toISOString(),
    },
  };
}

export async function classifyMeal(db: SupabaseClient, input: ClassifyInput): Promise<ClassifyResult> {
  try {
    let existing = input.existing;
    if (existing === undefined) {
      const { data, error } = await db.from("food_quality_analyses").select(ANALYSIS_COLUMNS).eq("meal_log_id", input.mealId).maybeSingle();
      if (error) throw Object.assign(new Error("read"), { code: error.code });
      existing = (data as unknown as AnalysisRow | null) ?? null;
    }
    const overrides = input.overrides ?? (existing ? latestOverrides(await loadOverrides(db, input.subject, input.mealId)) : []);
    const built = buildRow(input, existing, overrides);
    if (existing && built.unchanged) return { ok: true, quality: toMealQuality(existing), skipped: true };

    const update = () => db.from("food_quality_analyses").update(built.row).eq("meal_log_id", input.mealId);
    let error: { code?: string } | null;
    if (existing) {
      ({ error } = await update());
    } else {
      ({ error } = await db.from("food_quality_analyses").insert({ meal_log_id: input.mealId, ...subjectColumns(input.subject), ...built.row, original: built.original }));
      // Another delivery of the same message got here first: same meal, same row.
      if (error?.code === "23505") ({ error } = await update());
    }
    if (error) throw Object.assign(new Error("write"), { code: error.code });
    return { ok: true, quality: built.quality, skipped: false };
  } catch (err) {
    console.error("[food-quality] classification failed:", (err as { code?: string }).code ?? (err instanceof Error ? err.name : "unknown"));
    return { ok: false };
  }
}

/** Writes first classifications for many meals at once. A meal that got one
 * in the meantime keeps it. */
export async function insertClassifications(
  db: SupabaseClient,
  subject: Subject,
  person: PersonContext,
  meals: Array<{ mealId: string; foods: AssessableFood[]; totalKcal: number }>
): Promise<{ classified: number; failed: number }> {
  const out = { classified: 0, failed: 0 };
  for (let i = 0; i < meals.length; i += 100) {
    const rows = meals.slice(i, i + 100).map((m) => {
      const built = buildRow({ ...m, subject, trigger: "backfill", person }, null, []);
      return { meal_log_id: m.mealId, ...subjectColumns(subject), ...built.row, original: built.original };
    });
    const { error } = await db.from("food_quality_analyses").upsert(rows, { onConflict: "meal_log_id", ignoreDuplicates: true });
    if (error) console.error("[food-quality] classifications not written:", error.code ?? "unknown");
    out[error ? "failed" : "classified"] += rows.length;
  }
  return out;
}

function mergeAnswers(before: FoodQualityAnswer[], added: FoodQualityAnswer[]): FoodQualityAnswer[] {
  const same = (a: FoodQualityAnswer, b: FoodQualityAnswer) => a.questionId === b.questionId && a.componentKey === b.componentKey;
  return [...before.filter((a) => !added.some((b) => same(a, b))), ...added];
}

function reviewStatus(quality: MealFoodQuality, existing: AnalysisRow | null, trigger: ClassifyTrigger): AnalysisRow["review_status"] {
  if (quality.unknownCalories > 0) return existing?.review_status === "reviewed" && trigger !== "correction" ? "reviewed" : "unreviewed";
  return existing?.review_status === "reviewed" ? "reviewed" : "not_needed";
}

/** Applies a correction to a meal classified under an earlier framework
 * version, touching only the food corrected. */
export async function correctUnderOldFramework(db: SupabaseClient, mealId: string, existing: AnalysisRow, override: FoodQualityOverride): Promise<ClassifyResult> {
  const quality = correctStoredMeal(toMealQuality(existing), override);
  const { error } = await db
    .from("food_quality_analyses")
    .update({
      classification: quality.classification,
      discretionary_kcal: quality.discretionaryCalories,
      unknown_kcal: quality.unknownCalories,
      upf_kcal: quality.upfCalories,
      nova_unknown_kcal: quality.novaUnknownCalories,
      alcohol_kcal: quality.alcoholCalories,
      confidence: quality.confidence,
      source: quality.source,
      reason: quality.reason,
      components: quality.components,
      trigger: "override",
      updated_at: new Date().toISOString(),
    })
    .eq("meal_log_id", mealId);
  return error ? { ok: false } : { ok: true, quality, skipped: false };
}

/** What this reads from a food analysis, without importing the analyzer. */
export interface AnalyzedMeal {
  foods: StoredFood[];
  total_calories_min: number | null;
  total_calories_max: number | null;
}

/**
 * The call every meal-save path makes. Never throws. Returns the
 * classification when there is one, for the reply.
 *
 * `person` saves the lookups when the caller has already made them; null
 * means it already knows tracking is off.
 */
export async function classifySavedMeal(
  db: SupabaseClient,
  params: { mealId: string; isAdults: boolean; entityId: string; analysis: AnalyzedMeal; message?: string | null; trigger: ClassifyTrigger; person?: PersonContext | null }
): Promise<MealFoodQuality | null> {
  if (foodQualityRollout() === "off" || params.person === null) return null;
  const subject: Subject = { contactType: params.isAdults ? "adults" : "gym", contactId: params.entityId };
  try {
    let person = params.person;
    if (!person) {
      const { active, timezone } = await foodQualityActiveFor(db, subject);
      if (!active) return null;
      person = await loadPersonContext(db, subject, timezone);
    }
    const result = await classifyMeal(db, {
      mealId: params.mealId,
      subject,
      foods: toAssessableFoods(params.analysis.foods),
      totalKcal: mealKcal(params.analysis),
      message: params.message,
      trigger: params.trigger,
      person,
    });
    return result.ok ? result.quality : null;
  } catch (err) {
    console.error("[food-quality] classification skipped:", err instanceof Error ? err.name : "unknown");
    return null;
  }
}

/** Classifies a person's recent meals that have no classification yet, from
 * the foods stored with them. Run when tracking is switched on, so the last
 * 30 days mean something straight away. No model calls, and bounded. */
export async function classifyRecentMeals(
  db: SupabaseClient,
  subject: Subject,
  opts: { timezone: string; days?: number; limit?: number; now?: Date }
): Promise<{ classified: number; failed: number }> {
  const now = opts.now ?? new Date();
  const since = new Date(now.getTime() - (opts.days ?? 30) * 24 * 60 * 60 * 1000).toISOString();
  try {
    const meals = (await loadMeals(db, subject, { sinceIso: since })).filter((m) => !m.analysis).slice(0, opts.limit ?? 300);
    if (meals.length === 0) return { classified: 0, failed: 0 };
    const person = await loadPersonContext(db, subject, opts.timezone, now);
    return await insertClassifications(db, subject, person, meals.map((m) => ({ mealId: m.id, foods: toAssessableFoods(m.foods), totalKcal: mealKcal(m) })));
  } catch (err) {
    console.error("[food-quality] recent meals not classified:", err instanceof Error ? err.name : "unknown");
    return { classified: 0, failed: 0 };
  }
}
