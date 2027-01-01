import type { SupabaseClient } from "@supabase/supabase-js";

import {
  findAmbiguity,
  parseAiLabel,
  type AssessableFood,
  type FoodQualityAnswer,
  type FoodQualityCategory,
  type FoodQualityComponent,
  type FoodQualityGoal,
  type FoodQualityMeal,
  type FoodQualityOverride,
  type FoodQualityQuestion,
  type GoalSetBy,
  type MealFoodQuality,
  type SavedFoodRule,
} from "@nutriai/dashboard-core";
import { withoutPausedMeals } from "@nutriai/nutrition-core";

import { guidanceSubjectColumn } from "@/lib/guidance/activation";
import { localDate } from "@/lib/guidance/daily-totals";
import { mealLogSubjectColumn, type Subject } from "@/lib/nutrients/store";

// Reads for the 0072 tables, and the shapes they turn into. Every query is
// scoped to one person by their subject column. Nothing here checks
// permission: callers do, before they get this far (permissions.ts).

export type { Subject };

// ---- Targets ---------------------------------------------------------------

interface GoalRow {
  id: string;
  adults_contact_id: string | null;
  gym_client_id: string | null;
  target_percentage: number | string;
  enabled: boolean;
  client_can_edit: boolean;
  set_by: GoalSetBy;
  set_by_profile_id: string | null;
  origin: FoodQualityGoal["origin"];
  effective_from: string;
  effective_to: string | null;
  created_at: string;
}

const GOAL_COLUMNS = "id, adults_contact_id, gym_client_id, target_percentage, enabled, client_can_edit, set_by, set_by_profile_id, origin, effective_from, effective_to, created_at";

function toGoal(r: GoalRow, names: Map<string, string>): FoodQualityGoal {
  return {
    id: r.id,
    targetPercentage: Number(r.target_percentage),
    enabled: r.enabled,
    setBy: r.set_by,
    setByName: r.set_by_profile_id ? (names.get(r.set_by_profile_id) ?? null) : null,
    clientCanEdit: r.client_can_edit,
    effectiveFrom: r.effective_from,
    effectiveTo: r.effective_to,
    origin: r.origin,
    createdAt: r.created_at,
  };
}

/** Newest first: by start date, then by when it was set. */
const newestFirst = (a: FoodQualityGoal, b: FoodQualityGoal) =>
  b.effectiveFrom.localeCompare(a.effectiveFrom) || (a.effectiveTo == null ? -1 : b.effectiveTo == null ? 1 : Date.parse(b.createdAt) - Date.parse(a.createdAt));

export async function loadProfileNames(db: SupabaseClient, ids: Array<string | null>): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((i): i is string => !!i))];
  if (wanted.length === 0) return new Map();
  const { data } = await db.from("profiles").select("id, full_name").in("id", wanted);
  return new Map(((data ?? []) as Array<{ id: string; full_name?: string | null }>).filter((p) => p.full_name).map((p) => [p.id, p.full_name!]));
}

/** A person's targets, newest first. Throws if they can't be read: no goal
 * and an unreadable one must not look alike. */
export async function loadGoals(db: SupabaseClient, subject: Subject, opts: { names?: boolean } = {}): Promise<FoodQualityGoal[]> {
  const { data, error } = await db.from("food_quality_goals").select(GOAL_COLUMNS).eq(guidanceSubjectColumn(subject.contactType), subject.contactId);
  if (error) throw new Error(`food quality targets read failed: ${error.code ?? "unknown"}`);
  const rows = (data ?? []) as GoalRow[];
  const names = opts.names ? await loadProfileNames(db, rows.map((r) => r.set_by_profile_id)) : new Map<string, string>();
  return rows.map((r) => toGoal(r, names)).sort(newestFirst);
}

/** The same for many coach clients at once, by client id. */
export async function loadClientGoals(db: SupabaseClient, clientIds: string[]): Promise<Map<string, FoodQualityGoal[]>> {
  const out = new Map<string, FoodQualityGoal[]>();
  if (clientIds.length === 0) return out;
  const { data, error } = await db.from("food_quality_goals").select(GOAL_COLUMNS).in("gym_client_id", clientIds);
  if (error) throw new Error(`food quality targets read failed: ${error.code ?? "unknown"}`);
  const rows = (data ?? []) as GoalRow[];
  const names = await loadProfileNames(db, rows.map((r) => r.set_by_profile_id));
  for (const r of rows) out.set(r.gym_client_id!, [...(out.get(r.gym_client_id!) ?? []), toGoal(r, names)]);
  for (const list of out.values()) list.sort(newestFirst);
  return out;
}

// ---- Classified meals ------------------------------------------------------

export interface AnalysisRow {
  meal_log_id: string;
  framework_version: string;
  classification: FoodQualityCategory;
  total_kcal: number;
  discretionary_kcal: number;
  unknown_kcal: number;
  upf_kcal: number;
  nova_unknown_kcal: number;
  alcohol_kcal: number;
  confidence: MealFoodQuality["confidence"];
  source: MealFoodQuality["source"];
  reason: string;
  components: FoodQualityComponent[];
  said_cues: string | null;
  question: FoodQualityQuestion | null;
  question_status: "none" | "open" | "answered" | "skipped";
  answers: FoodQualityAnswer[];
  review_status: "not_needed" | "unreviewed" | "reviewed";
  input_hash: string;
}

export const ANALYSIS_COLUMNS =
  "meal_log_id, framework_version, classification, total_kcal, discretionary_kcal, unknown_kcal, upf_kcal, nova_unknown_kcal, alcohol_kcal, confidence, source, reason, components, said_cues, question, question_status, answers, review_status, input_hash";

export function toMealQuality(r: AnalysisRow): MealFoodQuality {
  return {
    frameworkVersion: r.framework_version,
    classification: r.classification,
    totalCalories: r.total_kcal,
    discretionaryCalories: r.discretionary_kcal,
    unknownCalories: r.unknown_kcal,
    upfCalories: r.upf_kcal,
    novaUnknownCalories: r.nova_unknown_kcal,
    alcoholCalories: r.alcohol_kcal,
    confidence: r.confidence,
    source: r.source,
    reason: r.reason,
    components: r.components ?? [],
    question: r.question_status === "open" ? r.question : null,
  };
}

/** A food as meal_logs stores it. */
export interface StoredFood {
  name?: string;
  calories_min?: number | null;
  calories_max?: number | null;
  protein_min?: number | null;
  protein_max?: number | null;
  /** "120g" or "100-120g". */
  estimated_cooked_weight_grams?: string | null;
  /** The food model's label, kept with the food (food-analyzer.ts). */
  food_quality?: unknown;
}

export interface MealRow {
  id: string;
  logged_at: string;
  meal_type: string | null;
  ai_summary: string | null;
  image_url: string | null;
  foods: StoredFood[] | null;
  total_calories_min: number | null;
  total_calories_max: number | null;
  client_id?: string | null;
  analysis: AnalysisRow | null;
}

const midpoint = (min: number | null | undefined, max: number | null | undefined): number => ((min ?? max ?? 0) + (max ?? min ?? 0)) / 2;

/** The meal's calories as every other screen shows them. */
export const mealKcal = (m: Pick<MealRow, "total_calories_min" | "total_calories_max">): number => Math.round(midpoint(m.total_calories_min, m.total_calories_max));

/** The middle of "100-120g". */
function grams(text: string | null | undefined): number {
  const found = (text ?? "").match(/\d+(\.\d+)?/g)?.slice(0, 2).map(Number) ?? [];
  return found.length ? found.reduce((a, n) => a + n, 0) / found.length : 0;
}

export function toAssessableFoods(stored: StoredFood[] | null | undefined): AssessableFood[] {
  const foods = (Array.isArray(stored) ? stored : []).filter((f) => f && typeof f.name === "string" && f.name.trim());
  // A meal logged from a plan gives its calories once, for the whole meal.
  // Weight is then the best there is for sharing them out; the assessment
  // scales what it's given to the meal's total.
  const byWeight = foods.every((f) => f.calories_min == null && f.calories_max == null);
  return foods.map((f) => ({
    name: f.name!.trim(),
    calories: byWeight ? grams(f.estimated_cooked_weight_grams) : midpoint(f.calories_min, f.calories_max),
    proteinG: f.protein_min == null && f.protein_max == null ? null : midpoint(f.protein_min, f.protein_max),
    ai: parseAiLabel(f.food_quality),
  }));
}

const MEAL_COLUMNS = "id, logged_at, meal_type, ai_summary, image_url, foods, total_calories_min, total_calories_max";

function withAnalysis(r: Record<string, unknown>): MealRow {
  // One row per meal, which PostgREST embeds as an object; older versions
  // wrap it in a list.
  const embedded = r.food_quality_analyses as AnalysisRow | AnalysisRow[] | null | undefined;
  const { food_quality_analyses: _embedded, ...meal } = r;
  return { ...(meal as unknown as MealRow), analysis: (Array.isArray(embedded) ? embedded[0] : embedded) ?? null };
}

/** A person's meals with their classifications. `pausedAt` leaves out what
 * "Pause sharing" hides from this viewer. Throws if they can't be read. */
export async function loadMeals(
  db: SupabaseClient,
  subject: Subject,
  range: { sinceIso: string; untilIso?: string; pausedAt?: string | null }
): Promise<MealRow[]> {
  let query = db
    .from("meal_logs")
    .select(`${MEAL_COLUMNS}, food_quality_analyses(${ANALYSIS_COLUMNS})`)
    .eq(mealLogSubjectColumn(subject.contactType), subject.contactId)
    .gte("logged_at", range.sinceIso);
  if (range.untilIso) query = query.lte("logged_at", range.untilIso);
  const { data, error } = await query.order("logged_at", { ascending: false }).limit(1000);
  if (error) throw new Error(`meals read failed: ${error.code ?? "unknown"}`);
  return withoutPausedMeals(((data ?? []) as unknown as Array<Record<string, unknown>>).map(withAnalysis), range.pausedAt);
}

/** One meal, if it's this person's. */
export async function loadMeal(db: SupabaseClient, subject: Subject, mealId: string): Promise<MealRow | null> {
  const { data, error } = await db
    .from("meal_logs")
    .select(`${MEAL_COLUMNS}, food_quality_analyses(${ANALYSIS_COLUMNS})`)
    .eq("id", mealId)
    .eq(mealLogSubjectColumn(subject.contactType), subject.contactId)
    .maybeSingle();
  if (error) throw new Error(`meal read failed: ${error.code ?? "unknown"}`);
  return data ? withAnalysis(data as unknown as Record<string, unknown>) : null;
}

export function toEngineMeal(m: MealRow, timezone: string): FoodQualityMeal {
  const a = m.analysis;
  return {
    mealId: m.id,
    localDate: localDate(m.logged_at, timezone),
    localHour: localHour(m.logged_at, timezone),
    totalKcal: mealKcal(m),
    quality: a
      ? { totalKcal: a.total_kcal, discretionaryKcal: a.discretionary_kcal, unknownKcal: a.unknown_kcal, upfKcal: a.upf_kcal, novaUnknownKcal: a.nova_unknown_kcal, alcoholKcal: a.alcohol_kcal, components: a.components ?? [] }
      : null,
  };
}

export function localHour(iso: string, timezone: string): number {
  return Number(new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", hour12: false }).format(new Date(iso))) % 24;
}

// ---- Corrections and saved foods -------------------------------------------

export interface OverrideRow {
  id: string;
  meal_log_id: string;
  component_key: string;
  food_name: string;
  original: { category?: FoodQualityCategory; discretionaryType?: string | null };
  category: FoodQualityOverride["category"];
  discretionary_type: FoodQualityOverride["discretionaryType"];
  nova_group: FoodQualityOverride["novaGroup"];
  discretionary_share: number | string | null;
  changed_by: GoalSetBy;
  changed_by_profile_id: string | null;
  reason: string | null;
  applies_to_future: boolean;
  created_at: string;
}

const OVERRIDE_COLUMNS = "id, meal_log_id, component_key, food_name, original, category, discretionary_type, nova_group, discretionary_share, changed_by, changed_by_profile_id, reason, applies_to_future, created_at";

/** A person's corrections, newest first; for one meal if given. */
export async function loadOverrides(db: SupabaseClient, subject: Subject, mealId?: string): Promise<OverrideRow[]> {
  let query = db.from("food_quality_overrides").select(OVERRIDE_COLUMNS).eq(guidanceSubjectColumn(subject.contactType), subject.contactId);
  if (mealId) query = query.eq("meal_log_id", mealId);
  const { data, error } = await query.order("created_at", { ascending: false }).limit(200);
  if (error) throw new Error(`corrections read failed: ${error.code ?? "unknown"}`);
  return (data ?? []) as unknown as OverrideRow[];
}

/** The correction in force for each food: the latest. */
export function latestOverrides(rows: OverrideRow[]): FoodQualityOverride[] {
  const seen = new Set<string>();
  return rows.flatMap((r) => {
    if (seen.has(r.component_key)) return [];
    seen.add(r.component_key);
    return [
      {
        componentKey: r.component_key,
        category: r.category,
        discretionaryType: r.discretionary_type,
        novaGroup: r.nova_group,
        discretionaryShare: r.discretionary_share == null ? null : Number(r.discretionary_share),
        by: r.changed_by === "coach" ? ("coach" as const) : ("person" as const),
      },
    ];
  });
}

export interface RuleRow {
  id: string;
  food_key: string;
  display_name: string;
  brand: string | null;
  variant: string | null;
  preparation: SavedFoodRule["preparation"];
  country: string | null;
  category: SavedFoodRule["category"];
  discretionary_type: SavedFoodRule["discretionaryType"];
  nova_group: SavedFoodRule["novaGroup"];
  discretionary_share: number | string | null;
  status: "learning" | "active" | "ended";
  confirmations: number;
  question_id: string | null;
  option_id: string | null;
  set_by: GoalSetBy;
  set_by_profile_id: string | null;
  last_confirmed_at: string;
}

const RULE_COLUMNS = "id, food_key, display_name, brand, variant, preparation, country, category, discretionary_type, nova_group, discretionary_share, status, confirmations, question_id, option_id, set_by, set_by_profile_id, last_confirmed_at";

/** Foods confirmed for this person, in use or still being learnt. */
export async function loadRuleRows(db: SupabaseClient, subject: Subject): Promise<RuleRow[]> {
  const { data, error } = await db.from("food_quality_food_rules").select(RULE_COLUMNS).eq(guidanceSubjectColumn(subject.contactType), subject.contactId).in("status", ["learning", "active"]);
  if (error) throw new Error(`saved foods read failed: ${error.code ?? "unknown"}`);
  return (data ?? []) as unknown as RuleRow[];
}

/** The ones used without asking. */
export function activeRules(rows: RuleRow[]): SavedFoodRule[] {
  return rows
    .filter((r) => r.status === "active")
    .map((r) => ({
      id: r.id,
      foodKey: r.food_key,
      displayName: r.display_name,
      brand: r.brand,
      variant: r.variant,
      preparation: r.preparation,
      country: r.country,
      category: r.category,
      discretionaryType: r.discretionary_type,
      novaGroup: r.nova_group,
      discretionaryShare: r.discretionary_share == null ? null : Number(r.discretionary_share),
      by: r.set_by === "coach" ? "coach" : "person",
    }));
}

/** An answer's wording, for showing what was said. */
export function answerLabel(answer: FoodQualityAnswer): string | null {
  return findAmbiguity(answer.questionId)?.options.find((o) => o.id === answer.optionId)?.label ?? null;
}
