import type { SupabaseClient } from "@supabase/supabase-js";

import { assessMeal, FOOD_QUALITY_FRAMEWORK_VERSION } from "@nutriai/dashboard-core";

import { loadContactFacts } from "@/lib/guidance/activation";

import { classifyMeal, insertClassifications, loadPersonContext } from "./record";
import { loadMeals, mealKcal, toAssessableFoods, type Subject } from "./store";

// Classifying meals logged before Food Quality was on, from what was stored
// with them. Like the micronutrient backfill next door: no model calls and
// no photos re-read, so its AI cost is nothing; a hard cap per run; a dry
// run unless told to write; and never run by the app, a cron or a test
// against a real database.
//
// Most of this is already covered without it: switching tracking on
// classifies that person's last 30 days. This is for going further back, or
// for applying a new framework version to old meals.
//
// A meal that has a classification is left alone, so a second run carries on
// where the first stopped. --reclassify redoes only those from an older
// framework version, and keeps every correction. Nothing here writes to
// meal_logs.

export const BACKFILL_HARD_LIMIT = 1000;
/** Further back than this, one person's meals could pass the 1,000 rows a
 * single read returns, and the oldest would be missed in silence. */
export const BACKFILL_MAX_DAYS = 180;

export interface FoodQualityBackfillResult {
  dryRun: boolean;
  frameworkVersion: string;
  people: number;
  scanned: number;
  alreadyDone: number;
  toClassify: number;
  written: number;
  failed: number;
  /** Of the meals to classify: how the calories came out. */
  totalKcal: number;
  discretionaryKcal: number;
  unknownKcal: number;
  /** Meals with something left unsettled. They stay marked as such. */
  partlyUnknown: number;
  estimatedAiCalls: 0;
  estimatedAiCostUsd: 0;
}

/** Everyone with tracking switched on. */
async function trackedSubjects(db: SupabaseClient): Promise<Subject[]> {
  const { data, error } = await db.from("food_quality_goals").select("adults_contact_id, gym_client_id").is("effective_to", null).eq("enabled", true);
  if (error) throw new Error(`food quality targets read failed: ${error.code ?? "unknown"}`);
  return ((data ?? []) as Array<{ adults_contact_id: string | null; gym_client_id: string | null }>).map((g) =>
    g.adults_contact_id ? { contactType: "adults", contactId: g.adults_contact_id } : { contactType: "gym", contactId: g.gym_client_id! }
  );
}

export async function backfillFoodQuality(
  db: SupabaseClient,
  opts: { dryRun: boolean; limit: number; days: number; subject?: Subject; reclassify?: boolean; now?: Date }
): Promise<FoodQualityBackfillResult> {
  const now = opts.now ?? new Date();
  let left = Math.max(0, Math.min(opts.limit, BACKFILL_HARD_LIMIT));
  const result: FoodQualityBackfillResult = {
    dryRun: opts.dryRun,
    frameworkVersion: FOOD_QUALITY_FRAMEWORK_VERSION,
    people: 0,
    scanned: 0,
    alreadyDone: 0,
    toClassify: 0,
    written: 0,
    failed: 0,
    totalKcal: 0,
    discretionaryKcal: 0,
    unknownKcal: 0,
    partlyUnknown: 0,
    estimatedAiCalls: 0,
    estimatedAiCostUsd: 0,
  };
  const sinceIso = new Date(now.getTime() - Math.min(opts.days, BACKFILL_MAX_DAYS) * 24 * 60 * 60 * 1000).toISOString();

  for (const subject of opts.subject ? [opts.subject] : await trackedSubjects(db)) {
    if (left <= 0) break;
    const facts = await loadContactFacts(db, subject.contactId, subject.contactType);
    if (!facts) continue;
    result.people++;
    const meals = await loadMeals(db, subject, { sinceIso });
    result.scanned += meals.length;
    const wanted = meals.filter((m) => !m.analysis || (opts.reclassify === true && m.analysis.framework_version !== FOOD_QUALITY_FRAMEWORK_VERSION)).slice(0, left);
    result.alreadyDone += meals.filter((m) => m.analysis).length - wanted.filter((m) => m.analysis).length;
    result.toClassify += wanted.length;
    left -= wanted.length;
    if (wanted.length === 0) continue;

    const person = await loadPersonContext(db, subject, facts.timezone, now);
    for (const m of wanted) {
      const q = assessMeal({ foods: toAssessableFoods(m.foods), totalCalories: mealKcal(m), said: m.analysis?.said_cues, answers: m.analysis?.answers, rules: person.rules, dailyCalorieGoal: person.dailyCalorieGoal });
      result.totalKcal += q.totalCalories;
      result.discretionaryKcal += q.discretionaryCalories;
      result.unknownKcal += q.unknownCalories;
      if (q.unknownCalories > 0) result.partlyUnknown++;
    }
    if (opts.dryRun) continue;

    const fresh = wanted.filter((m) => !m.analysis);
    const first = await insertClassifications(db, subject, person, fresh.map((m) => ({ mealId: m.id, foods: toAssessableFoods(m.foods), totalKcal: mealKcal(m) })));
    result.written += first.classified;
    result.failed += first.failed;
    for (const m of wanted.filter((x) => x.analysis)) {
      const r = await classifyMeal(db, { mealId: m.id, subject, foods: toAssessableFoods(m.foods), totalKcal: mealKcal(m), trigger: "backfill", person, existing: m.analysis });
      result[r.ok ? "written" : "failed"]++;
    }
  }
  return result;
}

