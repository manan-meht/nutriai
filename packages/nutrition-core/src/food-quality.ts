import type { SupabaseClient } from "@supabase/supabase-js";

// A coach's default Food Quality target, given to a client as they're added.
//
// Here because both the web and the mobile API add clients. Everything else
// about Food Quality lives in the web app (src/lib/food-quality).

/**
 * Copies the coach's default target onto a new client. Does nothing when the
 * coach has no default, or has switched it off, or the client already has a
 * target. `getAdmin` must return a service-role client: both tables are
 * closed to everyone else.
 *
 * Never throws. The client has been added by now, and that must stand
 * whether or not this works.
 */
export async function applyCoachFoodQualityDefault(
  getAdmin: () => SupabaseClient,
  params: { clientId: string; coachProfileId: string; timezone?: string | null; now?: Date }
): Promise<boolean> {
  try {
    const admin = getAdmin();
    const { data, error } = await admin
      .from("food_quality_coach_defaults")
      .select("target_percentage, enabled, client_can_edit")
      .eq("coach_profile_id", params.coachProfileId)
      .maybeSingle();
    if (error || !data || !data.enabled) return false;
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: params.timezone || "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(params.now ?? new Date());
    const { error: insertError } = await admin.from("food_quality_goals").insert({
      gym_client_id: params.clientId,
      target_percentage: data.target_percentage,
      enabled: true,
      client_can_edit: data.client_can_edit,
      set_by: "coach",
      set_by_profile_id: params.coachProfileId,
      origin: "coach_default",
      effective_from: today,
    });
    // 23505: they already have one, which a default never replaces.
    if (insertError && insertError.code !== "23505") console.error("[food-quality] coach default not applied:", insertError.code ?? "unknown");
    return !insertError;
  } catch {
    return false;
  }
}
