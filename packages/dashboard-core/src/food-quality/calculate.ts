import { DISCRETIONARY_TYPES, FOOD_QUALITY_CONFIG } from "./framework";
import { currentGoal, goalOn, type FoodQualityGoal } from "./goals";
import { foodKey } from "./names";
import type { DiscretionaryType, FoodQualityComponent } from "./types";

// Adding meals up. Every percentage here is calories divided by calories
// over the whole period. Daily percentages are never averaged: a 300 kcal
// day and a 3,000 kcal day don't weigh the same.

/** A logged meal, with its classification if it has one. Deleted meals, and
 * meals hidden while sharing is paused, must be left out by the caller. */
export interface FoodQualityMeal {
  mealId: string;
  /** In the person's own timezone. */
  localDate: string;
  localHour: number;
  /** The meal's calories now. */
  totalKcal: number;
  quality: {
    totalKcal: number;
    discretionaryKcal: number;
    unknownKcal: number;
    upfKcal: number;
    novaUnknownKcal: number;
    alcoholKcal: number;
    components: FoodQualityComponent[];
  } | null;
}

export type FoodQualityStatus = "within_target" | "at_target" | "above_target" | "needs_review" | "insufficient_data";

export const STATUS_LABELS: Record<FoodQualityStatus, string> = {
  within_target: "Within target",
  at_target: "At target",
  above_target: "Above target",
  needs_review: "Needs review",
  insufficient_data: "Insufficient data",
};

export interface FoodQualityPeriod {
  from: string;
  to: string;
  days: number;
  loggedDays: number;
  mealCount: number;
  /** Meals with no classification at all. */
  unclassifiedMeals: number;
  totalKcal: number;
  discretionaryKcal: number;
  /** Calories that might count: unsettled foods plus unclassified meals. */
  unknownKcal: number;
  upfKcal: number;
  alcoholKcal: number;
  /** Discretionary calories as a share of all calories eaten. Null with
   * nothing to divide by. */
  percentage: number | null;
  /** The most it could be if everything unknown turned out to count. */
  maxPercentage: number | null;
  upfPercentage: number | null;
  /** The target for the period, weighted by calories when it changed. Null
   * when tracking was never on. */
  targetPercentage: number | null;
  targetChanged: boolean;
  /** Percentage points above (+) or below (-) the target. */
  difference: number | null;
  status: FoodQualityStatus;
  /** Share of calories classified, and of days with a meal, 0 to 1. */
  classifiedShare: number | null;
  loggedShare: number;
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Every date from `from` to `to`, both included. */
export function datesBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < 400; d = addDays(d, 1)) out.push(d);
  return out;
}

/** A meal's figures, held to its current calories. If the meal's calories
 * were changed somewhere that didn't reclassify it, the shares carry over,
 * so discretionary calories can't exceed what was eaten. */
function mealFigures(m: FoodQualityMeal) {
  const total = Math.max(0, m.totalKcal);
  if (!m.quality) return { total, discretionary: 0, unknown: total, upf: 0, alcohol: 0 };
  const scale = m.quality.totalKcal > 0 ? total / m.quality.totalKcal : 0;
  // Nothing to scale from: a meal that gained calories after it was
  // classified with none is unclassified, not free.
  if (m.quality.totalKcal <= 0 && total > 0) return { total, discretionary: 0, unknown: total, upf: 0, alcohol: 0 };
  const discretionary = Math.min(total, m.quality.discretionaryKcal * scale);
  return {
    total,
    discretionary,
    unknown: Math.min(total - discretionary, m.quality.unknownKcal * scale),
    upf: Math.min(total, m.quality.upfKcal * scale),
    alcohol: Math.min(total, m.quality.alcoholKcal * scale),
  };
}

function minLoggedDays(days: number): number {
  const { today, sevenDays, thirtyDays } = FOOD_QUALITY_CONFIG.status.minLoggedDays;
  if (days <= 1) return today;
  if (days === 7) return sevenDays;
  if (days === 30) return thirtyDays;
  return Math.max(1, Math.ceil(days * FOOD_QUALITY_CONFIG.status.minLoggedDayShare));
}

export function summarizePeriod(params: { meals: FoodQualityMeal[]; goals: FoodQualityGoal[]; from: string; to: string }): FoodQualityPeriod {
  const { goals, from, to } = params;
  const meals = params.meals.filter((m) => m.localDate >= from && m.localDate <= to);
  const days = datesBetween(from, to).length;

  let total = 0;
  let discretionary = 0;
  let unknown = 0;
  let upf = 0;
  let alcohol = 0;
  let weightedTarget = 0;
  let weight = 0;
  const logged = new Set<string>();
  const targets = new Set<number>();
  for (const m of meals) {
    const f = mealFigures(m);
    total += f.total;
    discretionary += f.discretionary;
    unknown += f.unknown;
    upf += f.upf;
    alcohol += f.alcohol;
    logged.add(m.localDate);
    const goal = goalOn(goals, m.localDate);
    if (goal) {
      targets.add(goal.targetPercentage);
      weightedTarget += goal.targetPercentage * f.total;
      weight += f.total;
    }
  }

  // Meals from before tracking began still count towards the percentage, but
  // had no target to weigh. With none that did, today's target stands in.
  const now = currentGoal(goals);
  const target = weight > 0 ? weightedTarget / weight : (goalOn(goals, to)?.targetPercentage ?? (now?.enabled ? now.targetPercentage : null));

  const percentage = total > 0 ? (discretionary / total) * 100 : null;
  const max = total > 0 ? ((discretionary + unknown) / total) * 100 : null;
  const classifiedShare = total > 0 ? 1 - unknown / total : null;

  return {
    from,
    to,
    days,
    loggedDays: logged.size,
    mealCount: meals.length,
    unclassifiedMeals: meals.filter((m) => !m.quality).length,
    totalKcal: Math.round(total),
    discretionaryKcal: Math.round(discretionary),
    unknownKcal: Math.round(unknown),
    upfKcal: Math.round(upf),
    alcoholKcal: Math.round(alcohol),
    percentage: percentage == null ? null : round2(percentage),
    maxPercentage: max == null ? null : round2(max),
    upfPercentage: total > 0 ? round2((upf / total) * 100) : null,
    targetPercentage: target == null ? null : round2(target),
    targetChanged: targets.size > 1,
    difference: percentage == null || target == null ? null : round2(percentage - target),
    status: periodStatus({ percentage, max, target, loggedDays: logged.size, days, classifiedShare }),
    classifiedShare: classifiedShare == null ? null : round2(classifiedShare),
    loggedShare: days > 0 ? round2(logged.size / days) : 0,
  };
}

/**
 * Where a period stands. Too few logged days can't be judged at all. After
 * that the range decides: above the target even if nothing unknown counts,
 * or within it even if everything does. In between, the unknown foods decide
 * it, so it says so instead of guessing.
 */
function periodStatus(p: { percentage: number | null; max: number | null; target: number | null; loggedDays: number; days: number; classifiedShare: number | null }): FoodQualityStatus {
  if (p.percentage == null || p.max == null || p.target == null) return "insufficient_data";
  if (p.loggedDays < minLoggedDays(p.days)) return "insufficient_data";
  const target = round1(p.target);
  const low = round1(p.percentage);
  const high = round1(p.max);
  const tolerance = FOOD_QUALITY_CONFIG.status.atTargetTolerance + 1e-9;
  if (low - target > tolerance) return "above_target";
  if (high - target > tolerance) return (p.classifiedShare ?? 0) < FOOD_QUALITY_CONFIG.status.minClassifiedShare ? "insufficient_data" : "needs_review";
  return Math.abs(low - target) <= tolerance ? "at_target" : "within_target";
}

export interface FoodQualityTrendPoint {
  date: string;
  /** Null on a day with nothing logged: missing, not zero. */
  percentage: number | null;
  /** The seven days ending on this one, calories over calories. */
  rolling: number | null;
  target: number | null;
  /** Some of the day is still unclassified. */
  incomplete: boolean;
}

/** One point a day. Pass meals from six days before `from` too, or the first
 * rolling figures cover fewer days than they say. */
export function dailyTrend(params: { meals: FoodQualityMeal[]; goals: FoodQualityGoal[]; from: string; to: string }): FoodQualityTrendPoint[] {
  const byDay = new Map<string, { total: number; discretionary: number; unknown: number }>();
  for (const m of params.meals) {
    const f = mealFigures(m);
    const day = byDay.get(m.localDate) ?? { total: 0, discretionary: 0, unknown: 0 };
    byDay.set(m.localDate, { total: day.total + f.total, discretionary: day.discretionary + f.discretionary, unknown: day.unknown + f.unknown });
  }
  return datesBetween(params.from, params.to).map((date) => {
    const day = byDay.get(date);
    let total = 0;
    let discretionary = 0;
    for (const d of datesBetween(addDays(date, -6), date)) {
      total += byDay.get(d)?.total ?? 0;
      discretionary += byDay.get(d)?.discretionary ?? 0;
    }
    return {
      date,
      percentage: day && day.total > 0 ? round1((day.discretionary / day.total) * 100) : null,
      rolling: total > 0 ? round1((discretionary / total) * 100) : null,
      target: goalOn(params.goals, date)?.targetPercentage ?? null,
      incomplete: !!day && day.unknown > 0,
    };
  });
}

export interface FoodQualityContributor {
  key: string;
  name: string;
  discretionaryKcal: number;
  type: DiscretionaryType | null;
  times: number;
  /** Newest first. */
  mealIds: string[];
}

/** What to call it in a list of foods. Sugar goes under what it was in, since
 * nobody logs "sugar"; the chips in a burger meal are their own food. */
const contributorName = (c: FoodQualityComponent) => (c.partOf && /\bsugar\b/i.test(c.name) ? c.partOf : c.name);

/** Foods ranked by the discretionary calories they contributed. */
export function biggestContributors(meals: FoodQualityMeal[], from: string, to: string): FoodQualityContributor[] {
  const byFood = new Map<string, FoodQualityContributor>();
  const inRange = meals.filter((m) => m.localDate >= from && m.localDate <= to).sort((a, b) => b.localDate.localeCompare(a.localDate) || b.localHour - a.localHour);
  for (const m of inRange) {
    if (!m.quality) continue;
    const scale = m.quality.totalKcal > 0 ? Math.max(0, m.totalKcal) / m.quality.totalKcal : 0;
    for (const c of m.quality.components) {
      const kcal = c.discretionaryCalories * scale;
      if (kcal <= 0) continue;
      const name = contributorName(c);
      const key = foodKey(name);
      const entry = byFood.get(key) ?? { key, name, discretionaryKcal: 0, type: c.discretionaryType, times: 0, mealIds: [] };
      entry.discretionaryKcal += kcal;
      if (!entry.mealIds.includes(m.mealId)) {
        entry.mealIds.push(m.mealId);
        entry.times++;
      }
      byFood.set(key, entry);
    }
  }
  return [...byFood.values()]
    .map((c) => ({ ...c, discretionaryKcal: Math.round(c.discretionaryKcal) }))
    .filter((c) => c.discretionaryKcal > 0)
    .sort((a, b) => b.discretionaryKcal - a.discretionaryKcal || a.name.localeCompare(b.name));
}

export interface FoodQualityCategoryTotal {
  type: DiscretionaryType;
  label: string;
  kcal: number;
  /** Of discretionary calories, 0 to 1. */
  share: number;
  /** Separate meals it appeared in. */
  times: number;
}

export function categoryBreakdown(meals: FoodQualityMeal[], from: string, to: string): FoodQualityCategoryTotal[] {
  const totals = new Map<DiscretionaryType, { kcal: number; meals: Set<string> }>();
  for (const m of meals) {
    if (m.localDate < from || m.localDate > to || !m.quality) continue;
    const scale = m.quality.totalKcal > 0 ? Math.max(0, m.totalKcal) / m.quality.totalKcal : 0;
    for (const c of m.quality.components) {
      if (c.discretionaryCalories * scale <= 0) continue;
      const type = c.discretionaryType ?? "other";
      const entry = totals.get(type) ?? { kcal: 0, meals: new Set<string>() };
      entry.kcal += c.discretionaryCalories * scale;
      entry.meals.add(m.mealId);
      totals.set(type, entry);
    }
  }
  const sum = [...totals.values()].reduce((s, t) => s + t.kcal, 0);
  return DISCRETIONARY_TYPES.filter((t) => totals.has(t.id))
    .map((t) => ({ type: t.id, label: t.label, kcal: Math.round(totals.get(t.id)!.kcal), share: sum > 0 ? totals.get(t.id)!.kcal / sum : 0, times: totals.get(t.id)!.meals.size }))
    .sort((a, b) => b.kcal - a.kcal);
}

/** How the last seven days compare with the seven before, for a list. Null
 * unless both weeks have enough to compare. */
export function weekOverWeek(current: FoodQualityPeriod, previous: FoodQualityPeriod): { change: number; direction: "improving" | "declining" | "steady" } | null {
  const judged = (p: FoodQualityPeriod) => p.percentage != null && p.loggedDays >= minLoggedDays(7) && (p.classifiedShare ?? 0) >= 0.8;
  if (!judged(current) || !judged(previous)) return null;
  const change = round1(current.percentage! - previous.percentage!);
  const { trendPoints } = FOOD_QUALITY_CONFIG.insights;
  return { change, direction: change <= -trendPoints ? "improving" : change >= trendPoints ? "declining" : "steady" };
}
