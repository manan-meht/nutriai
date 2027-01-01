import type { SupabaseClient } from "@supabase/supabase-js";

import { isBillingWhitelisted } from "@/lib/billing/feature-flags";

// Who has Food Quality. Server-side only, and read at call time.
//
//   FOOD_QUALITY_ENABLED unset   nobody. The food model's prompt, every
//                                meal-save path and every screen behave as
//                                they did before the feature existed.
//   FOOD_QUALITY_ENABLED=beta    people whose account (their own, or their
//                                caregiver's or coach's) is on the billing
//                                test whitelist.
//   FOOD_QUALITY_ENABLED=true    everyone.
//
// Having it only means it's offered. Nothing is classified for a person
// until tracking is switched on for them.

export type FoodQualityRollout = "off" | "beta" | "all";

export function foodQualityRollout(): FoodQualityRollout {
  const value = process.env.FOOD_QUALITY_ENABLED;
  return value === "true" ? "all" : value === "beta" ? "beta" : "off";
}

/** Whether the people this account tracks have Food Quality. */
export async function foodQualityAvailable(db: SupabaseClient, ownerProfileId: string | null | undefined): Promise<boolean> {
  const rollout = foodQualityRollout();
  if (rollout !== "beta") return rollout === "all";
  if (!ownerProfileId) return false;
  const { data } = await db.from("profiles").select("email").eq("id", ownerProfileId).maybeSingle();
  return isBillingWhitelisted((data as { email?: string } | null)?.email);
}
