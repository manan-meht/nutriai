import { discretionaryShareOf, FOOD_QUALITY_INTEGRATION } from "@nutriai/health-scoring";
import { createServiceClient } from "@/lib/supabase/server";

/** Each meal's discretionary share, for the Food Balance Score. Empty, with
 * nothing read, while FOOD_QUALITY_INTEGRATION is off; empty too if the read
 * fails, which scores those meals as they are today. Pass only meals the
 * caller may see. apps/mobile-api has the same
 * function, so the app's score matches. */
export async function discretionarySharesForScore(mealIds: string[]): Promise<Map<string, number>> {
  const shares = new Map<string, number>();
  if (FOOD_QUALITY_INTEGRATION === "off" || mealIds.length === 0) return shares;
  const { data, error } = await createServiceClient()
    .from("food_quality_analyses")
    .select("meal_log_id, total_kcal, discretionary_kcal, unknown_kcal")
    .in("meal_log_id", mealIds);
  if (error) console.error("[food-quality] shares for the score:", error.message);
  for (const r of data ?? []) {
    const share = discretionaryShareOf({ totalKcal: r.total_kcal, discretionaryKcal: r.discretionary_kcal, unknownKcal: r.unknown_kcal });
    if (share != null) shares.set(r.meal_log_id, share);
  }
  return shares;
}
