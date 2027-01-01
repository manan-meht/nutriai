import type { SupabaseClient } from "@supabase/supabase-js";

import {
  addDays,
  biggestContributors,
  currentGoal,
  FOOD_QUALITY_CONFIG,
  foodKey,
  formatPercentage,
  isPreparationRemark,
  planningBudgetText,
  readAnswer,
  readFoodQualityQuery,
  statusLine,
  summarizePeriod,
  type FoodQualityComponent,
  type FoodQualityGoal,
  type FoodQualityMealDetail,
  type FoodQualityQuery,
  type MealFoodQuality,
} from "@nutriai/dashboard-core";

import { localDate } from "@/lib/guidance/daily-totals";

import { foodQualityAvailable, foodQualityRollout } from "./flags";
import { classifyMeal, loadPersonContext, type PersonContext } from "./record";
import { answerQuestion, correctFood } from "./review";
import { loadGoals, loadMeal, loadMeals, mealKcal, toAssessableFoods, toEngineMeal, toMealQuality, type MealRow, type Subject } from "./store";

// Food Quality on WhatsApp. Three things, all of them short:
//   - one line in the reply to a meal, when there's something to say
//   - one question about a meal, which can be ignored
//   - answers to questions about it, asked in ordinary words
// It only ever speaks in reply to the person, so it adds no messages of its
// own and needs no notification setting. None of it uses the model.

export interface WhatsAppFoodQuality {
  subject: Subject;
  timezone: string;
  goals: FoodQualityGoal[];
  person: PersonContext;
}

/** Null when this person doesn't have it on. Never throws: everything here
 * is an addition to a reply that has to go out anyway. */
export async function loadWhatsAppFoodQuality(db: SupabaseClient, params: { subject: Subject; ownerProfileId: string | null | undefined; timezone: string }): Promise<WhatsAppFoodQuality | null> {
  if (foodQualityRollout() === "off") return null;
  try {
    const { subject, timezone } = params;
    const [available, goals] = await Promise.all([foodQualityAvailable(db, params.ownerProfileId), loadGoals(db, subject)]);
    if (!available || !currentGoal(goals)?.enabled) return null;
    return { subject, timezone, goals, person: await loadPersonContext(db, subject, timezone) };
  } catch (err) {
    console.error("[food-quality] whatsapp load failed:", err instanceof Error ? err.message : "unknown");
    return null;
  }
}

const kcal = (n: number) => `${Math.round(n).toLocaleString("en-US")} kcal`;

/** The line for a meal's reply, which already gives its calories. Null when
 * there's nothing worth saying. */
export function mealLine(quality: MealFoodQuality | null): string | null {
  if (!quality || quality.discretionaryCalories < FOOD_QUALITY_CONFIG.whatsapp.minKcalToMention) return null;
  // To the nearest ten: it's an estimate, and shouldn't look like more.
  return `Includes about ${(Math.round(quality.discretionaryCalories / 10) * 10).toLocaleString("en-US")} discretionary kcal.`;
}

/** The question, for the end of the reply. */
export function mealQuestion(quality: MealFoodQuality | null): string | null {
  const q = quality?.question;
  if (!q) return null;
  return `${q.text}\n${q.options.map((o, i) => `${i + 1}. ${o.label}`).join("\n")}\n_Reply with a number, or ignore this to skip it._`;
}

/** What a message needs to be understood as being about a saved meal. */
export interface RecentMeal {
  mealId: string;
  savedAt: string;
}

/**
 * Replies to a message that is about Food Quality, or returns null to let the
 * meal logger have it. `recent` is the meal last logged in this chat.
 */
export async function foodQualityReply(
  db: SupabaseClient,
  fq: WhatsAppFoodQuality,
  params: { text: string; recent: RecentMeal | null; now?: Date }
): Promise<string | null> {
  const { text } = params;
  const now = params.now ?? new Date();
  const query = readFoodQualityQuery(text);
  if (query) return answerQuery(db, fq, query, params.recent, text, now);

  const windowMs = FOOD_QUALITY_CONFIG.clarification.replyWindowHours * 60 * 60 * 1000;
  if (!params.recent || now.getTime() - Date.parse(params.recent.savedAt) > windowMs) return null;
  const counted = /^(do ?n.?t|do not|dont) count (it|this|that)\.?$/i.test(text.trim()) ? false : /^count (it|this|that)\.?$/i.test(text.trim()) ? true : null;
  // A cheap check first, so an ordinary message costs no lookup.
  if (counted === null && text.trim().length > 60) return null;

  const meal = await loadMeal(db, fq.subject, params.recent.mealId);
  const analysis = meal?.analysis;
  if (!meal || !analysis) return null;
  const actor = { kind: "whatsapp", contactId: fq.subject.contactId } as const;
  const who = { contactId: fq.subject.contactId, contactType: fq.subject.contactType, actor, now };

  if (analysis.question_status === "open" && analysis.question) {
    const optionId = readAnswer(analysis.question, text);
    if (optionId) {
      const result = await answerQuestion(db, { ...who, mealId: meal.id, optionId });
      return result.ok ? outcomeText(result.meal, "Thanks.") : result.message;
    }
  }

  const foodNames = (meal.foods ?? []).map((f) => f?.name ?? "").filter(Boolean);
  if (isPreparationRemark(text, foodNames)) {
    const before = toMealQuality(analysis);
    const result = await classifyMeal(db, { mealId: meal.id, subject: fq.subject, foods: toAssessableFoods(meal.foods), totalKcal: mealKcal(meal), message: text, trigger: "answer", person: fq.person, existing: analysis });
    if (!result.ok) return "I couldn't update that just now. Please try again in a little while.";
    const same = result.quality.discretionaryCalories === before.discretionaryCalories && result.quality.unknownCalories === before.unknownCalories;
    return same ? "Thanks, noted. It doesn't change the discretionary calories for this meal." : outcomeText({ discretionaryKcal: result.quality.discretionaryCalories, unknownKcal: result.quality.unknownCalories }, "Thanks, updated.");
  }

  if (counted !== null) {
    const target = mainComponent(analysis.components, !counted);
    if (!target) return null;
    const result = await correctFood(db, {
      ...who,
      input: { mealId: meal.id, componentKey: target.key, category: counted ? "DISCRETIONARY" : target.novaGroup === 4 ? "FUNCTIONAL_PROCESSED" : "TRADITIONAL_PREPARATION" },
    });
    return result.ok ? outcomeText(result.meal, `Done, I've changed ${target.name}.`) : result.message;
  }
  return null;
}

function outcomeText(meal: Pick<FoodQualityMealDetail, "discretionaryKcal" | "unknownKcal">, lead: string): string {
  if (meal.unknownKcal > 0) return `${lead} I'll leave about ${kcal(meal.unknownKcal)} of this meal as not yet known.`;
  return meal.discretionaryKcal > 0 ? `${lead} This meal includes about ${kcal(meal.discretionaryKcal)} discretionary.` : `${lead} Nothing in this meal counts as discretionary.`;
}

/** The food a remark like "don't count it" means: the largest that counts
 * (or that doesn't, for "count it"). */
function mainComponent(components: FoodQualityComponent[], counting: boolean): FoodQualityComponent | null {
  const pool = components.filter((c) => (counting ? c.discretionaryCalories > 0 : c.discretionaryCalories === 0));
  return [...pool].sort((a, b) => (counting ? b.discretionaryCalories - a.discretionaryCalories : b.calories - a.calories))[0] ?? null;
}

async function answerQuery(db: SupabaseClient, fq: WhatsAppFoodQuality, query: FoodQualityQuery, recent: RecentMeal | null, text: string, now: Date): Promise<string> {
  const today = localDate(now.toISOString(), fq.timezone);
  const since = (days: number) => new Date(now.getTime() - (days + 1) * 24 * 60 * 60 * 1000).toISOString();

  if (query.kind === "why" || query.kind === "change") {
    const rows = await loadMeals(db, fq.subject, { sinceIso: since(7) });
    return query.kind === "why" ? whyText(rows, text, recent) : changeText(rows, recent);
  }

  const days = query.kind === "amount" && query.period === "today" ? 1 : query.kind === "amount" && query.period === "month" ? 30 : 7;
  const meals = (await loadMeals(db, fq.subject, { sinceIso: since(days) })).map((r) => toEngineMeal(r, fq.timezone));
  const from = addDays(today, -(days - 1));
  const period = summarizePeriod({ meals, goals: fq.goals, from, to: today });
  const when = days === 1 ? "today" : `in the last ${days} days`;
  if (period.totalKcal === 0) return `There are no meals logged ${when} yet.`;

  const unsettled = period.unknownKcal > 0 ? ` Another ${kcal(period.unknownKcal)} ${days === 1 ? "is" : "are"} from foods I couldn't classify.` : "";
  const amount = `About ${kcal(period.discretionaryKcal)} discretionary ${when}, which is ${formatPercentage(period.percentage ?? 0)} of ${kcal(period.totalKcal)}.${unsettled}`;

  if (query.kind === "sources") {
    const top = biggestContributors(meals, from, today).slice(0, 3);
    if (top.length === 0) return `Nothing you've logged ${when} counted as discretionary.`;
    return `Your biggest sources ${when}:\n${top.map((c, i) => `${i + 1}. ${c.name}: about ${kcal(c.discretionaryKcal)}${c.times > 1 ? `, ${c.times} times` : ""}`).join("\n")}`;
  }

  const goal = currentGoal(fq.goals)!;
  const status = statusLine(period, { reader: "self", name: null });
  if (query.kind === "target") {
    const budget = fq.person.dailyCalorieGoal ? planningBudgetText(fq.person.dailyCalorieGoal, goal.targetPercentage) : null;
    return `Your target is to stay under ${formatPercentage(goal.targetPercentage)} of your calories.${budget ? ` ${budget}` : ""}\n\n${amount}\n${status}`;
  }
  return `${amount}\n${status}`;
}

function whyText(rows: MealRow[], text: string, recent: RecentMeal | null): string {
  const asked = new Set(foodKey(text).split(" "));
  const all = rows.flatMap((r) => (r.analysis?.components ?? []).map((c) => ({ c, mealId: r.id })));
  const named = all.filter(({ c }) => foodKey(c.partOf ? `${c.name} ${c.partOf}` : c.name).split(" ").some((t) => asked.has(t)));
  // The food they name; failing that, the last meal's.
  const pool = named.length ? named : all.filter((x) => x.mealId === (recent?.mealId ?? rows[0]?.id));
  const chosen = [...pool].sort((a, b) => (named.length ? 0 : b.c.discretionaryCalories - a.c.discretionaryCalories))[0]?.c;
  if (!chosen) return "I couldn't find that in your meals from the last 7 days.";
  const verdict = chosen.discretionaryCalories > 0 ? `About ${kcal(chosen.discretionaryCalories)} of it counts as discretionary.` : chosen.unknownCalories > 0 ? "I couldn't tell, so it isn't counted either way." : "It doesn't count as discretionary.";
  const sure = chosen.confidence === "HIGH" ? "" : " This is an estimate.";
  return `${chosen.name}: ${chosen.reason} ${verdict}${sure}\n\nIf that's not right, tell me how it was made, for example "This was homemade."`;
}

function changeText(rows: MealRow[], recent: RecentMeal | null): string {
  const meal = rows.find((r) => r.id === recent?.mealId) ?? rows[0];
  if (!meal?.analysis) return "Log a meal first, and then I can change how it's classified.";
  const question = meal.analysis.question_status === "open" ? mealQuestion(toMealQuality(meal.analysis)) : null;
  if (question) return question;
  const counting = mainComponent(meal.analysis.components, true);
  const target = counting ?? mainComponent(meal.analysis.components, false);
  if (!target) return "There's nothing to change in your last meal.";
  return counting
    ? `In your last meal, ${target.name} counts as discretionary. Reply *don't count it* to change that, or tell me how it was made, for example "This was homemade."`
    : `Nothing in your last meal counts as discretionary. Reply *count it* if ${target.name} should.`;
}

/** For "show today", under the day's totals. */
export async function todayLine(db: SupabaseClient, fq: WhatsAppFoodQuality, now = new Date()): Promise<string | null> {
  try {
    const today = localDate(now.toISOString(), fq.timezone);
    const rows = await loadMeals(db, fq.subject, { sinceIso: new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000).toISOString() });
    const period = summarizePeriod({ meals: rows.map((r) => toEngineMeal(r, fq.timezone)), goals: fq.goals, from: today, to: today });
    if (period.discretionaryKcal < FOOD_QUALITY_CONFIG.whatsapp.minKcalToMention) return null;
    return `Discretionary: about ${kcal(period.discretionaryKcal)} (${formatPercentage(period.percentage ?? 0)}).`;
  } catch {
    return null;
  }
}
