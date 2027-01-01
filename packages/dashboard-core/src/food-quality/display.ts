import type { FoodQualityPeriod, FoodQualityStatus, FoodQualityTrendPoint } from "./calculate";
import { formatPercentage } from "./insights";
import type { FoodQualityView } from "./view-types";

// How the figures are drawn and worded, the same on web and app.

const SCALES = [10, 20, 30, 50, 75, 100];

export interface TargetBar {
  /** What the right end of the bar stands for, in %. */
  scale: number;
  /** All in % of the bar's width. */
  target: number | null;
  /** Discretionary calories up to the target, and past it. */
  within: number;
  beyond: number;
  /** Calories that might count. Drawn lighter, after the rest. */
  unsettled: number;
}

/** The card's bar. The target sits well inside it, so it reads as a marker to
 * stay under and not as something to fill. */
export function targetBar(p: Pick<FoodQualityPeriod, "percentage" | "maxPercentage" | "targetPercentage">): TargetBar {
  const percentage = p.percentage ?? 0;
  const max = Math.max(percentage, p.maxPercentage ?? 0);
  const target = p.targetPercentage;
  const needed = Math.max((target ?? 0) * 1.6, percentage * 1.1, Math.min(max, (target ?? 10) * 3));
  const scale = SCALES.find((s) => s >= needed) ?? 100;
  const width = (n: number) => (Math.min(n, scale) / scale) * 100;
  const within = target == null ? percentage : Math.min(percentage, target);
  return {
    scale,
    target: target == null ? null : width(target),
    within: width(within),
    beyond: width(percentage) - width(within),
    unsettled: width(max) - width(percentage),
  };
}

/** The top of the trend chart: a round number above everything drawn. */
export function chartMax(points: FoodQualityTrendPoint[]): number {
  const highest = Math.max(0, ...points.flatMap((p) => [p.percentage ?? 0, p.rolling ?? 0, p.target ?? 0]));
  return SCALES.find((s) => s >= highest * 1.05) ?? 100;
}

/** What a period's figures leave out, or null when they leave out nothing. */
export function coverageText(p: FoodQualityPeriod): string | null {
  if (p.mealCount === 0) return null;
  const parts: string[] = [];
  if (p.classifiedShare != null && p.classifiedShare < 0.995) parts.push(`${Math.floor(p.classifiedShare * 100)}% of calories classified`);
  if (p.loggedDays < p.days) parts.push(`meals logged on ${p.loggedDays} of ${p.days} ${p.days === 1 ? "day" : "days"}`);
  if (parts.length === 0) return null;
  const text = parts.join(", ");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

/** "7%", or "7% to 9%" while foods that might count are unsettled. */
export function percentageRange(p: FoodQualityPeriod): string | null {
  if (p.percentage == null) return null;
  const low = formatPercentage(p.percentage);
  const high = formatPercentage(p.maxPercentage ?? p.percentage);
  return low === high ? low : `${low} to ${high}`;
}

/** Calm colours only: amber at most, never red. */
export function statusTone(status: FoodQualityStatus): "good" | "attention" | "neutral" {
  if (status === "within_target" || status === "at_target") return "good";
  return status === "above_target" ? "attention" : "neutral";
}

/** Who may change the target, in the reader's words. Null when there's
 * nothing to explain. */
export function targetOwnershipText(view: Pick<FoodQualityView, "goal" | "isCoachClient" | "permissions" | "reader" | "name" | "role">): string | null {
  const { goal } = view;
  if (!goal) return null;
  const setBy = `Set by ${goal.setByText}.`;
  if (!view.isCoachClient) return setBy;
  if (view.role === "coach") return `${setBy} ${view.name ?? "Your client"} ${goal.clientCanEdit ? "can" : "can't"} change it.`;
  return view.permissions.setTarget ? `${setBy} You can change it.` : `${setBy} Ask your coach if you'd like it changed.`;
}
