import { FOOD_QUALITY_CONFIG } from "./framework";

// The target: what it may be, what it means in calories, and which one
// applied on a given day.

export type GoalSetBy = "self" | "person" | "caregiver" | "coach";

/** One stretch of time with one target. Ordered by effectiveFrom, and never
 * edited afterwards: a change closes this one and adds another, so the list
 * is also the history of who changed what. */
export interface FoodQualityGoal {
  id: string;
  targetPercentage: number;
  enabled: boolean;
  setBy: GoalSetBy;
  setByName: string | null;
  clientCanEdit: boolean;
  /** Local dates, YYYY-MM-DD. `effectiveTo` is the first day it no longer
   * applies; equal to effectiveFrom when it was replaced the same day. */
  effectiveFrom: string;
  effectiveTo: string | null;
  /** Individually set, a coach's default for new clients, or set for several
   * clients at once. */
  origin: "individual" | "coach_default" | "bulk";
  createdAt: string;
}

/** A valid target, or why it isn't one. Whole or half percentages. */
export function parseTargetPercentage(value: unknown): { ok: true; value: number } | { ok: false; message: string } {
  const { minTargetPercentage: min, maxTargetPercentage: max } = FOOD_QUALITY_CONFIG;
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  if (!Number.isFinite(n) || n < min || n > max) {
    return { ok: false, message: `Choose a target from ${min}% to ${max}%. To stop tracking, switch Food Quality off instead.` };
  }
  return { ok: true, value: Math.round(n * 10) / 10 };
}

export interface PlanningBudget {
  dailyKcal: number;
  weeklyKcal: number;
}

/** What the target comes to on the daily calorie goal. A planning figure: it
 * is never compared with what was actually eaten, which is a share of actual
 * calories. */
export function planningBudget(dailyCalorieGoal: number | null | undefined, targetPercentage: number): PlanningBudget | null {
  if (!dailyCalorieGoal || dailyCalorieGoal <= 0) return null;
  const daily = (dailyCalorieGoal * targetPercentage) / 100;
  return { dailyKcal: Math.round(daily), weeklyKcal: Math.round(daily * 7) };
}

const fmt = (n: number) => n.toLocaleString("en-US");

export function planningBudgetText(dailyCalorieGoal: number | null | undefined, targetPercentage: number): string {
  const budget = planningBudget(dailyCalorieGoal, targetPercentage);
  return budget
    ? `Approximately ${fmt(budget.dailyKcal)} kcal per day or ${fmt(budget.weeklyKcal)} kcal per week.`
    : "Set a daily calorie goal to see this in calories.";
}

/** The target that applied on a day, if tracking was on. */
export function goalOn(goals: FoodQualityGoal[], date: string): FoodQualityGoal | null {
  return goals.find((g) => g.enabled && g.effectiveFrom <= date && (g.effectiveTo == null || date < g.effectiveTo)) ?? null;
}

/** The setting now, on or off. */
export function currentGoal(goals: FoodQualityGoal[]): FoodQualityGoal | null {
  return goals.find((g) => g.effectiveTo == null) ?? null;
}
