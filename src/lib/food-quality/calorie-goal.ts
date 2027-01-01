import type { SupabaseClient } from "@supabase/supabase-js";

import { mapRowToFoodBalanceProfile, resolveMacroTargets, type RawFoodBalanceProfileRow } from "@/lib/food-balance/adapter";
import { getGuidanceState } from "@/lib/guidance/activation";
import { targetForDate } from "@/lib/guidance/daily-totals";
import { loadTargetRows } from "@/lib/guidance/view";
import type { FoodBalanceProfileFields } from "@nutriai/nutrition-core";

import type { Subject } from "./store";

// The daily calorie goal the person already has, wherever it came from: the
// Guidance target when they're in Guidance, otherwise the Tracking
// dashboard's (set by hand, or worked out from their profile). Food Quality
// never sets one of its own.

const PROFILE_COLUMNS =
  "date_of_birth, age, weight_kg, height_cm, gender, activity_level, resistance_training_status, derived_activity_level, strength_exercise_frequency, preferred_units, nutrition_goals, target_weight_kg, custom_macro_targets";

export async function loadDailyCalorieGoal(db: SupabaseClient, subject: Subject, date: string): Promise<number | null> {
  try {
    const state = await getGuidanceState(db, subject.contactId, subject.contactType);
    if (state.mode === "guidance") {
      const target = targetForDate(await loadTargetRows(db, subject.contactId, subject.contactType), date);
      if (target && target.caloriesKcal > 0) return Math.round(target.caloriesKcal);
    }
    const { data } = await db
      .from(subject.contactType === "gym" ? "gym_clients" : "adults_contacts")
      .select(PROFILE_COLUMNS)
      .eq("id", subject.contactId)
      .maybeSingle();
    if (!data) return null;
    const row = data as unknown as RawFoodBalanceProfileRow & { custom_macro_targets?: FoodBalanceProfileFields["customMacroTargets"] };
    const custom = row.custom_macro_targets?.calories?.target;
    if (custom && custom > 0) return Math.round(custom);
    const profile = mapRowToFoodBalanceProfile(row);
    const computed = profile ? resolveMacroTargets(profile, undefined).activeMacroTargets.calories?.target : null;
    return computed && computed > 0 ? Math.round(computed) : null;
  } catch {
    // Without it, budgets aren't shown in calories and questions use the
    // fixed threshold. Nothing else depends on it.
    return null;
  }
}
