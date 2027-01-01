import { type FoodQualityCategoryTotal, type FoodQualityContributor, type FoodQualityMeal, type FoodQualityPeriod, weekOverWeek } from "./calculate";
import { FOOD_QUALITY_CONFIG } from "./framework";
import type { DiscretionaryType } from "./types";

// What to say about it. Every sentence comes from this person's own figures,
// and none is offered from a period that can't be judged yet.
//
// Never here: cutting a food out altogether, skipping a meal, exercising it
// off, eating more to bring the percentage down, or using up what's left of
// the budget.

export interface FoodQualityInsight {
  id: string;
  kind: "status" | "opportunity" | "progress" | "encouragement" | "review";
  text: string;
}

export interface InsightContext {
  /** Who is reading: the person themselves, or someone who supports them. */
  reader: "self" | "supporter";
  /** First name, for a supporter's view. */
  name: string | null;
  /** From the person's profile: "vegetarian", "vegan", allergies, foods
   * they avoid. Swaps that break one are never suggested. */
  avoids: string[];
}

interface Swap {
  text: string;
  /** What's in it, matched against `avoids`. */
  contains: string[];
}

/** Realistic swaps, by what they'd replace. First that suits the person. */
const SWAPS: Record<DiscretionaryType, { noun: string; swaps: Swap[] }> = {
  sugary_beverages: {
    noun: "Sweetened drinks",
    swaps: [
      { text: "unsweetened drinks", contains: [] },
    ],
  },
  desserts_sweets: {
    noun: "Desserts and sweets",
    swaps: [
      { text: "fruit with plain yoghurt", contains: ["dairy", "milk", "lactose", "yoghurt"] },
      { text: "fresh fruit", contains: [] },
    ],
  },
  packaged_snacks: {
    noun: "Packaged snacks",
    swaps: [
      { text: "roasted chana or a handful of nuts", contains: ["nuts", "nut", "peanut", "peanuts", "tree nuts"] },
      { text: "roasted chana or fruit", contains: ["chickpea", "chickpeas", "chana"] },
      { text: "fruit", contains: [] },
    ],
  },
  fast_food: { noun: "Fast food", swaps: [{ text: "a freshly made version", contains: [] }] },
  fried_snacks: { noun: "Fried snacks", swaps: [{ text: "something steamed, roasted or grilled", contains: [] }] },
  industrial_convenience: { noun: "Ready-made meals", swaps: [{ text: "a simple freshly cooked meal", contains: [] }] },
  alcohol: { noun: "Alcohol", swaps: [{ text: "alcohol-free evenings", contains: [] }] },
  other: { noun: "Added sugar and other extras", swaps: [{ text: "a little less added sugar", contains: [] }] },
};

const DIET_AVOIDS: Record<string, string[]> = {
  vegan: ["dairy", "milk", "yoghurt", "egg", "eggs", "meat", "fish", "honey"],
  "dairy free": ["dairy", "milk", "yoghurt"],
  "lactose intolerant": ["dairy", "milk", "yoghurt", "lactose"],
  "nut allergy": ["nuts", "nut", "peanut", "peanuts", "tree nuts"],
  "nut free": ["nuts", "nut", "peanut", "peanuts", "tree nuts"],
};

function avoided(avoids: string[]): Set<string> {
  const out = new Set<string>();
  for (const raw of avoids) {
    const a = raw.toLowerCase().replace(/[_-]/g, " ").trim();
    out.add(a);
    for (const word of DIET_AVOIDS[a] ?? []) out.add(word);
  }
  return out;
}

const percent = (share: number) => `${Math.round(share * 100)}%`;
/** "7%", "7.5%". */
export function formatPercentage(n: number): string {
  const r = Math.round(n * 10) / 10;
  return `${Number.isInteger(r) ? r : r.toFixed(1)}%`;
}

const COUNT_WORDS = ["zero", "one", "two", "three", "four", "five"];

/** The figures behind an insight can be trusted. */
function reliable(p: FoodQualityPeriod): boolean {
  return p.status !== "insufficient_data" && p.status !== "needs_review" && p.targetPercentage != null;
}

/** The one line under the card's status. */
export function statusLine(p: FoodQualityPeriod, ctx: Pick<InsightContext, "reader" | "name">): string {
  const self = ctx.reader === "self";
  const who = self ? "You're" : `${ctx.name ?? "They"}${ctx.name ? " is" : "'re"}`;
  const whose = self ? "your" : "their";
  switch (p.status) {
    case "within_target":
      return `${who} within ${whose} target.`;
    case "at_target":
      return `${who} right at ${whose} target.`;
    case "above_target": {
      // In calories of what was eaten, so it reads as a size, not a debt.
      const over = Math.max(0, Math.round(p.discretionaryKcal - (p.totalKcal * (p.targetPercentage ?? 0)) / 100));
      return `Above ${whose} target by about ${over.toLocaleString("en-US")} kcal over ${p.days === 1 ? "the day" : `${p.days} days`}.`;
    }
    case "needs_review":
      return "A few foods could change this. Answering about them settles it.";
    case "insufficient_data":
      return p.totalKcal > 0 && p.unknownKcal > p.totalKcal / 2
        ? "Most of these meals haven't been classified yet."
        : `Log meals on a few more days to see where ${self ? "you stand" : "things stand"}.`;
  }
}

export function foodQualityInsights(params: {
  /** Periods of seven days, newest first: this week, last week, and so on. */
  weeks: FoodQualityPeriod[];
  categories: FoodQualityCategoryTotal[];
  contributors: FoodQualityContributor[];
  meals: FoodQualityMeal[];
  context: InsightContext;
}): FoodQualityInsight[] {
  const { weeks, categories, contributors, meals, context } = params;
  const now = weeks[0];
  const self = context.reader === "self";
  const your = self ? "your" : context.name ? `${context.name}'s` : "their";
  const Your = your.charAt(0).toUpperCase() + your.slice(1);
  const you = self ? "you" : (context.name ?? "them");
  const out: FoodQualityInsight[] = [];
  if (!now) return out;

  if (!reliable(now)) {
    if (now.status === "needs_review") {
      out.push({
        id: "review",
        kind: "review",
        text: `Between ${formatPercentage(now.percentage ?? 0)} and ${formatPercentage(now.maxPercentage ?? 0)} of ${your} calories were discretionary this week. Settling the open foods will show which.`,
      });
    }
    return out;
  }

  const above = now.status === "above_target";
  const cfg = FOOD_QUALITY_CONFIG.insights;

  // The largest realistic opportunity, only when there's a reason to change.
  if (above) {
    const top = categories.find((c) => c.share >= cfg.categoryShare && c.times >= cfg.minCategoryOccurrences);
    if (top) {
      const avoid = avoided(context.avoids);
      const { noun, swaps } = SWAPS[top.type];
      const swap = swaps.find((s) => !s.contains.some((c) => avoid.has(c))) ?? swaps[swaps.length - 1];
      const some = COUNT_WORDS[Math.max(1, Math.min(3, Math.floor(top.times / 2)))];
      const verb = self ? "could help you move closer to your target" : `could bring ${you} closer to the target`;
      const opening = `${noun} contributed ${percent(top.share)} of ${your} discretionary calories this week.`;
      const idea =
        top.type === "alcohol"
          ? `One or two more ${swap.text} ${verb}.`
          : top.type === "other"
            ? `${swap.text.charAt(0).toUpperCase()}${swap.text.slice(1)} ${verb}.`
            : `Switching ${some} of them to ${swap.text} ${verb}.`;
      out.push({ id: `category:${top.type}`, kind: "opportunity", text: `${opening} ${idea}` });
    } else if (contributors[0] && now.discretionaryKcal > 0 && contributors[0].times >= 2) {
      const c = contributors[0];
      out.push({
        id: `food:${c.key}`,
        kind: "opportunity",
        text: `${c.name} came up ${c.times} times this week, about ${c.discretionaryKcal.toLocaleString("en-US")} discretionary kcal. Having it a little less often, or a smaller portion, would make the biggest difference.`,
      });
    }

    const afternoon = afternoonSnacks(meals, now);
    if (afternoon && out.length < 2) {
      const avoid = avoided(context.avoids);
      // Not yoghurt twice in a row.
      const noYoghurt = avoid.has("yoghurt") || avoid.has("dairy") || out.some((i) => i.text.includes("yoghurt"));
      const snack = noYoghurt ? "fruit or roasted chana" : "Greek yoghurt with fruit or roasted chana";
      out.push({
        id: "afternoon",
        kind: "opportunity",
        text: `Most of ${your} discretionary calories come from afternoon snacks. ${self ? "Consider" : "You could suggest"} ${snack} on some days.`,
      });
    }
  }

  // Change over the last three weeks, if every one of them can be trusted.
  const three = weeks.slice(0, 3);
  if (three.length === 3 && three.every((w) => w.percentage != null && reliable(w))) {
    const from = three[2].percentage!;
    const to = three[0].percentage!;
    if (from - to >= cfg.trendPoints) {
      out.push({ id: "trend:down", kind: "progress", text: `${Your} discretionary calories decreased from ${formatPercentage(from)} to ${formatPercentage(to)} over the last three weeks.` });
    } else if (to - from >= cfg.trendPoints && above) {
      out.push({ id: "trend:up", kind: "progress", text: `${Your} discretionary calories went from ${formatPercentage(from)} to ${formatPercentage(to)} over the last three weeks.` });
    }
  }

  const steady = weeks.slice(0, 3);
  if (!above && steady.length === 3 && steady.every((w) => w.status === "within_target")) {
    out.push({
      id: "steady",
      kind: "encouragement",
      text: self ? "You're consistently within your target. Continue focusing on your protein and fibre goals." : `${context.name ?? "They"} ${context.name ? "is" : "are"} consistently within target. Protein and fibre are the next things to look at.`,
    });
  }
  return out;
}

function afternoonSnacks(meals: FoodQualityMeal[], week: FoodQualityPeriod): boolean {
  const [start, end] = FOOD_QUALITY_CONFIG.insights.afternoonHours;
  let afternoon = 0;
  let all = 0;
  let times = 0;
  for (const m of meals) {
    if (m.localDate < week.from || m.localDate > week.to || !m.quality) continue;
    all += m.quality.discretionaryKcal;
    if (m.localHour >= start && m.localHour < end && m.quality.discretionaryKcal > 0) {
      afternoon += m.quality.discretionaryKcal;
      times++;
    }
  }
  const cfg = FOOD_QUALITY_CONFIG.insights;
  return all > 0 && afternoon / all > cfg.afternoonShare && times >= cfg.minAfternoonOccurrences;
}

/** What a coach could raise next, from the figures on their screen. */
export function coachingOpportunities(params: {
  weeks: FoodQualityPeriod[];
  insights: FoodQualityInsight[];
  mealsToReview: number;
  name: string | null;
}): string[] {
  const out: string[] = [];
  const { weeks, insights, mealsToReview } = params;
  const name = params.name ?? "this client";
  const now = weeks[0];
  if (!now) return out;
  if (mealsToReview > 0) out.push(`Review ${mealsToReview} ${mealsToReview === 1 ? "meal" : "meals"} that couldn't be classified. It makes the figures more reliable.`);
  for (const i of insights) if (i.kind === "opportunity") out.push(i.text);
  const change = weeks[1] ? weekOverWeek(now, weeks[1]) : null;
  if (change?.direction === "improving") out.push(`Down ${Math.abs(change.change)} points on last week. Worth acknowledging with ${name}.`);
  const judged = weeks.slice(0, 3).filter((w) => w.status === "above_target").length;
  if (judged === 3) out.push(`Above target three weeks running. The target may need to start higher for ${name}, then come down.`);
  if (now.loggedDays < now.days && now.loggedDays <= 4) out.push(`Only ${now.loggedDays} of the last ${now.days} days have a meal logged, so ask about logging first.`);
  return out.slice(0, 4);
}


