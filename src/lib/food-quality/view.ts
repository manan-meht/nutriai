import type { SupabaseClient } from "@supabase/supabase-js";

import {
  addDays,
  biggestContributors,
  CATEGORY_LABELS,
  categoryBreakdown,
  coachingOpportunities,
  currentGoal,
  dailyTrend,
  discretionaryTypeLabel,
  foodQualityInsights,
  summarizePeriod,
  type DiscretionaryType,
  type FoodQualityActionResult,
  type FoodQualityContributor,
  type FoodQualityGoal,
  type FoodQualityGoalEntry,
  type FoodQualityMealDetail,
  type FoodQualityRange,
  type FoodQualityView,
  type GoalSetBy,
} from "@nutriai/dashboard-core";
import { signMealPhotoBatch } from "@nutriai/nutrition-core";

import { loadContactFacts } from "@/lib/guidance/activation";
import type { GuidanceActor, GuidanceContactType } from "@/lib/guidance/authorization";
import { localDate } from "@/lib/guidance/daily-totals";
import { sharingPauseFor } from "@/lib/guidance/sharing";

import { loadDailyCalorieGoal } from "./calorie-goal";
import { foodQualityAvailable, foodQualityRollout } from "./flags";
import { NOT_FOUND, UNAVAILABLE } from "./goals";
import { foodQualityAccess } from "./permissions";
import { classifyRecentMeals } from "./record";
import { loadGoals, loadMeals, loadOverrides, loadProfileNames, loadRuleRows, mealKcal, toEngineMeal, toMealQuality, type MealRow, type OverrideRow, type RuleRow, type Subject } from "./store";

// Everything a Food Quality screen shows, worked out once on the server for
// the web and the app. Reads only the person's own rows, leaves out meals
// hidden by "Pause sharing" before anything is added up, and answers
// not_found to anyone with no business here.

/** The rolling average needs six days before the first of the thirty. */
const WINDOW_DAYS = 30 + 6;
const MAX_CONTRIBUTORS = 12;
const MEALS_PER_CONTRIBUTOR = 5;
const MAX_TO_REVIEW = 20;
/** Supabase returns at most 1,000 rows, and a custom range this long stays
 * well under it. */
export const MAX_RANGE_DAYS = 92;

interface Who {
  contactId: string;
  contactType: GuidanceContactType;
  actor: GuidanceActor;
}

const firstName = (fullName: string | null) => fullName?.trim().split(/\s+/)[0] || null;

/** Who set or changed something, as this reader would say it. */
function byText(by: GoalSetBy, byName: string | null, reader: { role: GoalSetBy; personName: string | null }): string {
  const readerIsPerson = reader.role === "self" || reader.role === "person";
  switch (by) {
    case "self":
    case "person":
      return readerIsPerson ? "you" : (reader.personName ?? "them");
    case "coach":
      return reader.role === "coach" ? "you" : byName ? `your coach, ${firstName(byName)}` : "your coach";
    case "caregiver":
      return reader.role === "caregiver" ? "you" : (firstName(byName) ?? "your family");
  }
}

function goalEntry(g: FoodQualityGoal, reader: { role: GoalSetBy; personName: string | null }): FoodQualityGoalEntry {
  const who = byText(g.setBy, g.setByName, reader);
  return {
    id: g.id,
    targetPercentage: g.targetPercentage,
    enabled: g.enabled,
    clientCanEdit: g.clientCanEdit,
    setByText: g.origin === "coach_default" && reader.role === "coach" ? "your default for new clients" : who,
    from: g.effectiveFrom,
    to: g.effectiveTo,
    changedAt: g.createdAt,
  };
}

function mealTitle(m: MealRow): string {
  const names = (m.foods ?? []).map((f) => f?.name?.trim()).filter((n): n is string => !!n);
  if (names.length === 0) return m.ai_summary?.trim() || "Meal";
  return names.length <= 3 ? names.join(", ") : `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;
}

export function toMealDetail(m: MealRow, timezone: string, photoUrl: string | null): FoodQualityMealDetail {
  const kcal = mealKcal(m);
  const base = { mealId: m.id, loggedAt: m.logged_at, localDate: localDate(m.logged_at, timezone), mealType: m.meal_type, title: mealTitle(m), photoUrl, totalKcal: kcal };
  if (!m.analysis) {
    return { ...base, discretionaryKcal: 0, unknownKcal: kcal, classification: "UNKNOWN", confidence: "LOW", source: "NONE", reason: "This meal hasn't been classified yet.", components: [], question: null, reviewStatus: "unreviewed", pending: true, frameworkVersion: null };
  }
  const q = toMealQuality(m.analysis);
  return {
    ...base,
    discretionaryKcal: q.discretionaryCalories,
    unknownKcal: q.unknownCalories,
    classification: q.classification,
    confidence: q.confidence,
    source: q.source,
    reason: q.reason,
    components: q.components,
    question: q.question,
    reviewStatus: m.analysis.review_status,
    pending: false,
    frameworkVersion: q.frameworkVersion,
  };
}

async function mealDetails(db: SupabaseClient, rows: MealRow[], ids: Iterable<string>, timezone: string): Promise<Record<string, FoodQualityMealDetail>> {
  const wanted = new Set(ids);
  const chosen = rows.filter((r) => wanted.has(r.id));
  const photos = await signMealPhotoBatch(db, chosen.map((r) => r.image_url));
  return Object.fromEntries(chosen.map((r, i) => [r.id, toMealDetail(r, timezone, photos[i])]));
}

const contributorMeals = (list: FoodQualityContributor[]) => list.flatMap((c) => c.mealIds);
const trimmed = (list: FoodQualityContributor[]) => list.slice(0, MAX_CONTRIBUTORS).map((c) => ({ ...c, mealIds: c.mealIds.slice(0, MEALS_PER_CONTRIBUTOR) }));

/** Foods the person avoids, from the dietary profile the rest of the
 * product uses for suggestions. */
async function loadAvoids(db: SupabaseClient, subject: Subject): Promise<string[]> {
  const { data } = await db
    .from(subject.contactType === "gym" ? "gym_clients" : "adults_contacts")
    .select("dietary_profile")
    .eq("id", subject.contactId)
    .maybeSingle();
  const p = ((data as { dietary_profile?: Record<string, unknown> } | null)?.dietary_profile ?? {}) as Record<string, unknown>;
  const out: string[] = [];
  if (p.explicit_vegan === true || p.prefers_plant_based_suggestions === true) out.push("vegan");
  if (p.explicit_avoids_dairy === true) out.push("dairy free");
  if (p.explicit_avoids_lactose === true) out.push("lactose intolerant");
  return out;
}

/** Days ago, in ISO, with a day to spare for any timezone. */
const sinceIso = (now: Date, days: number) => new Date(now.getTime() - (days + 1) * 24 * 60 * 60 * 1000).toISOString();

export type ViewResult = { ok: true; view: FoodQualityView } | typeof NOT_FOUND | typeof UNAVAILABLE;

export async function loadFoodQualityView(db: SupabaseClient, params: Who & { now?: Date }): Promise<ViewResult> {
  if (foodQualityRollout() === "off") return UNAVAILABLE;
  const facts = await loadContactFacts(db, params.contactId, params.contactType);
  if (!facts || !foodQualityAccess(params.actor, facts, null)) return NOT_FOUND;
  if (!(await foodQualityAvailable(db, facts.caregiverId))) return UNAVAILABLE;

  const subject: Subject = { contactType: params.contactType, contactId: facts.contactId };
  const now = params.now ?? new Date();
  const today = localDate(now.toISOString(), facts.timezone);
  const [goals, dailyCalorieGoal] = await Promise.all([loadGoals(db, subject, { names: true }), loadDailyCalorieGoal(db, subject, today)]);
  const goal = currentGoal(goals);
  const { role, permissions } = foodQualityAccess(params.actor, facts, goal)!;
  const personName = firstName(facts.fullName);
  const reader = { role, personName };
  const readerKind = role === "self" || role === "person" ? ("self" as const) : ("supporter" as const);

  const base = {
    reader: readerKind,
    role,
    name: readerKind === "supporter" ? personName : null,
    isCoachClient: facts.relationshipType === "coach_client",
    permissions,
    goal: goal ? goalEntry(goal, reader) : null,
    dailyCalorieGoal,
    timezone: facts.timezone,
    today,
    goalHistory: goals.slice(0, 50).map((g) => goalEntry(g, reader)),
  };
  if (!goal?.enabled) return { ok: true, view: { ...base, state: "off", data: null } };

  const pausedAt = await sharingPauseFor(db, facts, params.actor.kind !== "caregiver");
  const window = { sinceIso: sinceIso(now, WINDOW_DAYS), pausedAt };
  let rows = await loadMeals(db, subject, window);
  // Meals that missed their classification (a failure at the time, or a
  // large bulk change) get one now, from what's stored with them.
  if (rows.some((r) => !r.analysis)) {
    const { classified } = await classifyRecentMeals(db, subject, { timezone: facts.timezone, days: WINDOW_DAYS + 1, now });
    if (classified > 0) rows = await loadMeals(db, subject, window);
  }

  const meals = rows.map((r) => toEngineMeal(r, facts.timezone));
  const period = (days: number, endDaysAgo = 0) => summarizePeriod({ meals, goals, from: addDays(today, -(days - 1) - endDaysAgo), to: addDays(today, -endDaysAgo) });
  const from7 = addDays(today, -6);
  const from30 = addDays(today, -29);
  const sevenDays = period(7);
  const weeks = [sevenDays, period(7, 7), period(7, 14)];
  const contributors = { sevenDays: biggestContributors(meals, from7, today), thirtyDays: biggestContributors(meals, from30, today) };
  const categories = { sevenDays: categoryBreakdown(meals, from7, today), thirtyDays: categoryBreakdown(meals, from30, today) };

  const toReview = rows
    .filter((r) => localDate(r.logged_at, facts.timezone) >= from30)
    .filter((r) => !r.analysis || (r.analysis.unknown_kcal > 0 && r.analysis.review_status !== "reviewed"))
    .map((r) => r.id);

  const [avoids, overrides, ruleRows] = await Promise.all([loadAvoids(db, subject), loadOverrides(db, subject), loadRuleRows(db, subject)]);
  const names = await loadProfileNames(db, [...overrides, ...ruleRows].map((o) => ("changed_by_profile_id" in o ? o.changed_by_profile_id : o.set_by_profile_id)));
  const insights = foodQualityInsights({ weeks, categories: categories.sevenDays, contributors: contributors.sevenDays, meals, context: { reader: readerKind, name: base.name, avoids } });

  // A correction to a meal hidden from this reader stays hidden too.
  const visible = new Set(rows.map((r) => r.id));
  const shownOverrides = pausedAt ? overrides.filter((o) => visible.has(o.meal_log_id)) : overrides;
  const shown = { sevenDays: trimmed(contributors.sevenDays), thirtyDays: trimmed(contributors.thirtyDays) };
  const reviewing = toReview.slice(0, MAX_TO_REVIEW);

  return {
    ok: true,
    view: {
      ...base,
      state: "on",
      data: {
        todayPeriod: period(1),
        sevenDays,
        previousSevenDays: weeks[1],
        thirtyDays: period(30),
        trend: dailyTrend({ meals, goals, from: from30, to: today }),
        contributors: shown,
        categories,
        insights: insights.slice(0, 3),
        meals: await mealDetails(db, rows, [...contributorMeals(shown.sevenDays), ...contributorMeals(shown.thirtyDays), ...reviewing, ...shownOverrides.slice(0, 20).map((o) => o.meal_log_id)], facts.timezone),
        toReview: reviewing,
        corrections: shownOverrides.slice(0, 20).map((o) => correctionEntry(o, names, reader)),
        savedFoods: ruleRows.filter((r) => r.status === "active").map((r) => savedFood(r, names, reader)),
        frequentFoods:
          role === "coach"
            ? [...contributors.thirtyDays].sort((a, b) => b.times - a.times || b.discretionaryKcal - a.discretionaryKcal).slice(0, 5).map(({ name, times }) => ({ name, times }))
            : [],
        opportunities: role === "coach" ? coachingOpportunities({ weeks, insights, mealsToReview: toReview.length, name: personName }) : [],
      },
    },
  };
}

const kindText = (category: keyof typeof CATEGORY_LABELS, type: string | null | undefined) =>
  category === "DISCRETIONARY" && type ? `${CATEGORY_LABELS.DISCRETIONARY}, ${discretionaryTypeLabel(type as DiscretionaryType).toLowerCase()}` : CATEGORY_LABELS[category];

function correctionEntry(o: OverrideRow, names: Map<string, string>, reader: { role: GoalSetBy; personName: string | null }) {
  return {
    id: o.id,
    mealId: o.meal_log_id,
    foodName: o.food_name,
    from: kindText(o.original?.category ?? "UNKNOWN", o.original?.discretionaryType),
    to: kindText(o.category, o.discretionary_type),
    byText: byText(o.changed_by, o.changed_by_profile_id ? (names.get(o.changed_by_profile_id) ?? null) : null, reader),
    reason: o.reason,
    appliesToFuture: o.applies_to_future,
    at: o.created_at,
  };
}

const PREPARATION_TEXT: Record<string, string> = { homemade: "homemade", restaurant: "from a local restaurant", fast_food_chain: "from a fast-food chain", packaged: "ready-made" };

function savedFood(r: RuleRow, names: Map<string, string>, reader: { role: GoalSetBy; personName: string | null }) {
  return {
    id: r.id,
    name: r.display_name,
    detail: [kindText(r.category, r.discretionary_type), r.brand, r.variant, r.preparation ? PREPARATION_TEXT[r.preparation] : null].filter(Boolean).join(", "),
    byText: byText(r.set_by, r.set_by_profile_id ? (names.get(r.set_by_profile_id) ?? null) : null, reader),
    confirmedAt: r.last_confirmed_at,
  };
}

/** The same figures for dates of the reader's choosing. */
export async function loadFoodQualityRange(db: SupabaseClient, params: Who & { from: unknown; to: unknown; now?: Date }): Promise<FoodQualityActionResult<{ range: FoodQualityRange }>> {
  const facts = await loadContactFacts(db, params.contactId, params.contactType);
  if (!facts || !foodQualityAccess(params.actor, facts, null)) return NOT_FOUND;
  if (!(await foodQualityAvailable(db, facts.caregiverId))) return UNAVAILABLE;

  const now = params.now ?? new Date();
  const today = localDate(now.toISOString(), facts.timezone);
  const isDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`));
  if (!isDate(params.from) || !isDate(params.to) || params.from > params.to) return { ok: false, kind: "invalid", message: "Choose a start date that comes before the end date." };
  const from = params.from;
  const to = params.to > today ? today : params.to;
  if (from > to) return { ok: false, kind: "invalid", message: "Choose dates up to today." };
  if (addDays(from, MAX_RANGE_DAYS - 1) < to) return { ok: false, kind: "invalid", message: `Choose up to ${MAX_RANGE_DAYS} days at a time.` };

  const subject: Subject = { contactType: params.contactType, contactId: facts.contactId };
  const pausedAt = await sharingPauseFor(db, facts, params.actor.kind !== "caregiver");
  const [goals, rows] = await Promise.all([
    loadGoals(db, subject),
    loadMeals(db, subject, { sinceIso: `${addDays(from, -7)}T00:00:00.000Z`, untilIso: `${addDays(to, 2)}T00:00:00.000Z`, pausedAt }),
  ]);
  const meals = rows.map((r) => toEngineMeal(r, facts.timezone));
  const contributors = trimmed(biggestContributors(meals, from, to));
  return {
    ok: true,
    range: {
      period: summarizePeriod({ meals, goals, from, to }),
      trend: dailyTrend({ meals, goals, from, to }),
      contributors,
      categories: categoryBreakdown(meals, from, to),
      meals: await mealDetails(db, rows, contributorMeals(contributors), facts.timezone),
    },
  };
}

/** For a page that shows this beside other things: null when there's nothing
 * to show, and a failure is no reason to lose the page. */
export async function foodQualityForPage(db: SupabaseClient, params: Who): Promise<FoodQualityView | null> {
  try {
    const result = await loadFoodQualityView(db, params);
    return result.ok ? result.view : null;
  } catch (err) {
    console.error("[food-quality] view failed:", err instanceof Error ? err.message : "unknown");
    return null;
  }
}
