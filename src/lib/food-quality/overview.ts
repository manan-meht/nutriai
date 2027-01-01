import type { SupabaseClient } from "@supabase/supabase-js";

import { addDays, currentGoal, summarizePeriod, weekOverWeek, type FoodQualityActionResult, type FoodQualityClientRow, type FoodQualityMeal, type FoodQualityOverview } from "@nutriai/dashboard-core";
import { fetchSharingPauses, isHiddenByPause } from "@nutriai/nutrition-core";

import { localDate } from "@/lib/guidance/daily-totals";

import { foodQualityAvailable } from "./flags";
import { UNAVAILABLE } from "./goals";
import { loadClientGoals } from "./store";

// The coach's table: every client's target and where they stand. Starts from
// the clients this coach trains, so nobody else's can appear in it.

const PAGE = 1000;
const MAX_PAGES = 20;

interface Row {
  client_id: string;
  id: string;
  logged_at: string;
  total_calories_min: number | null;
  total_calories_max: number | null;
  food_quality_analyses: Figures | Figures[] | null;
}
interface Figures {
  total_kcal: number;
  discretionary_kcal: number;
  unknown_kcal: number;
  upf_kcal: number;
  nova_unknown_kcal: number;
  alcohol_kcal: number;
  review_status: string;
}

/** Calories only: no food names, photos or messages are needed here. */
async function loadClientMeals(db: SupabaseClient, clientIds: string[], sinceIso: string): Promise<Row[]> {
  const out: Row[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const { data, error } = await db
      .from("meal_logs")
      .select("id, client_id, logged_at, total_calories_min, total_calories_max, food_quality_analyses(total_kcal, discretionary_kcal, unknown_kcal, upf_kcal, nova_unknown_kcal, alcohol_kcal, review_status)")
      .in("client_id", clientIds)
      .gte("logged_at", sinceIso)
      .order("logged_at", { ascending: false })
      .order("id", { ascending: true })
      .range(page * PAGE, (page + 1) * PAGE - 1);
    if (error) throw new Error(`meals read failed: ${error.code ?? "unknown"}`);
    out.push(...((data ?? []) as unknown as Row[]));
    if ((data ?? []).length < PAGE) break;
  }
  return out;
}

export async function loadFoodQualityOverview(db: SupabaseClient, params: { coachProfileId: string; now?: Date }): Promise<FoodQualityActionResult<{ overview: FoodQualityOverview }>> {
  if (!(await foodQualityAvailable(db, params.coachProfileId))) return UNAVAILABLE;
  const now = params.now ?? new Date();
  const [{ data: clientRows, error }, { data: coachDefault }] = await Promise.all([
    db.from("gym_clients").select("id, full_name, timezone").eq("trainer_id", params.coachProfileId).is("deleted_at", null),
    db.from("food_quality_coach_defaults").select("target_percentage, enabled, client_can_edit").eq("coach_profile_id", params.coachProfileId).maybeSingle(),
  ]);
  if (error) throw new Error(`clients read failed: ${error.code ?? "unknown"}`);
  const clients = (clientRows ?? []) as Array<{ id: string; full_name: string; timezone: string | null }>;
  const ids = clients.map((c) => c.id);

  const goals = await loadClientGoals(db, ids);
  const tracked = clients.filter((c) => currentGoal(goals.get(c.id) ?? [])?.enabled).map((c) => c.id);
  const since = new Date(now.getTime() - 31 * 24 * 60 * 60 * 1000).toISOString();
  const [pauses, meals] = await Promise.all([fetchSharingPauses(db, clients), tracked.length ? loadClientMeals(db, tracked, since) : Promise.resolve([])]);
  const byClient = new Map<string, Row[]>();
  for (const m of meals) {
    if (isHiddenByPause(m.logged_at, pauses[m.client_id])) continue;
    byClient.set(m.client_id, [...(byClient.get(m.client_id) ?? []), m]);
  }

  const rows = clients.map((c): FoodQualityClientRow => {
    const own = goals.get(c.id) ?? [];
    const goal = currentGoal(own);
    const base = {
      clientId: c.id,
      name: c.full_name,
      enabled: goal?.enabled === true,
      targetPercentage: goal?.targetPercentage ?? null,
      clientCanEdit: goal?.clientCanEdit ?? false,
      setByText: !goal ? null : goal.origin === "coach_default" ? "your default" : goal.setBy === "coach" ? "you" : "the client",
      individuallySet: goal != null && goal.origin === "individual",
      sharingPaused: pauses[c.id] != null,
    };
    if (!goal?.enabled) return { ...base, sevenDays: null, thirtyDays: null, status: null, trend: null, classifiedShare: null, mealsToReview: 0 };

    const timezone = c.timezone ?? "Asia/Kolkata";
    const today = localDate(now.toISOString(), timezone);
    const logged = byClient.get(c.id) ?? [];
    const figures = (m: Row) => (Array.isArray(m.food_quality_analyses) ? m.food_quality_analyses[0] : m.food_quality_analyses) ?? null;
    const engine = logged.map((m): FoodQualityMeal => {
      const a = figures(m);
      const kcal = Math.round(((m.total_calories_min ?? m.total_calories_max ?? 0) + (m.total_calories_max ?? m.total_calories_min ?? 0)) / 2);
      return {
        mealId: m.id,
        localDate: localDate(m.logged_at, timezone),
        localHour: 0,
        totalKcal: kcal,
        quality: a ? { totalKcal: a.total_kcal, discretionaryKcal: a.discretionary_kcal, unknownKcal: a.unknown_kcal, upfKcal: a.upf_kcal, novaUnknownKcal: a.nova_unknown_kcal, alcoholKcal: a.alcohol_kcal, components: [] } : null,
      };
    });
    const period = (days: number, ago = 0) => summarizePeriod({ meals: engine, goals: own, from: addDays(today, -(days - 1) - ago), to: addDays(today, -ago) });
    const week = period(7);
    const month = period(30);
    return {
      ...base,
      sevenDays: { percentage: week.percentage, maxPercentage: week.maxPercentage, difference: week.difference },
      thirtyDays: { percentage: month.percentage },
      status: week.status,
      trend: weekOverWeek(week, period(7, 7)),
      classifiedShare: week.classifiedShare,
      mealsToReview: logged.filter((m) => {
        const a = figures(m);
        return localDate(m.logged_at, timezone) > addDays(today, -30) && (!a || (a.unknown_kcal > 0 && a.review_status !== "reviewed"));
      }).length,
    };
  });

  return {
    ok: true,
    overview: {
      clients: rows.sort((a, b) => a.name.localeCompare(b.name)),
      coachDefault: coachDefault ? { targetPercentage: Number(coachDefault.target_percentage), enabled: coachDefault.enabled, clientCanEdit: coachDefault.client_can_edit } : null,
    },
  };
}
