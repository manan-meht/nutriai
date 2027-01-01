import type { SupabaseClient } from "@supabase/supabase-js";

// "Pause sharing", enforced.
//
// A tracked person can pause sharing from their own dashboard (see
// end-user-core's setSharingPaused). While it's paused, whoever tracks them,
// a coach or a family caregiver, sees nothing logged from that moment on:
// not the meal, its photo, or any total worked out from it. Meals from
// before the pause stay visible, and resuming shares everything again,
// including what was logged in between (decided 2026-12-31).
//
// This is where the app keeps that rule. Everything that shows a person's
// meals to someone else reads the pause with fetchSharingPauses and drops
// the hidden meals with withoutPausedMeals BEFORE counting, averaging or
// signing photos, so a total can't give away a meal the list leaves out.
// The person's own views (their dashboard, WhatsApp) never call it.
//
// The database has the same rule for anyone querying it with their own
// sign-in: private.hidden_by_pause, in migration 0073. Change one, change
// both. scripts/sharing/verify-paused-meals.sh checks that they agree.

/** Someone who may have paused sharing. `relationship_type` is the
 * adults_contacts column; coach clients don't have one. */
export interface PausablePerson {
  id: string;
  relationship_type?: string | null;
}

/**
 * When each of these people paused sharing. People who haven't are left out.
 *
 * `admin` must be a service-role client. end_user_access_settings has RLS on
 * with no policies, so a signed-in user's client reads it as empty, which
 * would look like "nobody has paused".
 *
 * Throws when the pause can't be read. Showing the meals anyway would share
 * exactly what the person asked not to share.
 */
export async function fetchSharingPauses(admin: SupabaseClient, people: PausablePerson[]): Promise<Record<string, string>> {
  // "self" is the account holder tracking themselves: there's nobody to
  // hide from.
  const ids = people.filter((p) => p.relationship_type !== "self").map((p) => p.id);
  if (ids.length === 0) return {};
  const { data, error } = await admin.from("end_user_access_settings").select("contact_id, paused_at").in("contact_id", ids);
  if (error) throw new Error(`Couldn't check whether sharing is paused: ${error.message}`);
  const pauses: Record<string, string> = {};
  for (const row of (data ?? []) as Array<{ contact_id: string; paused_at: string | null }>) {
    if (row.paused_at) pauses[row.contact_id] = row.paused_at;
  }
  return pauses;
}

/** Whether a meal logged at `loggedAt` is hidden by a pause. Compares
 * instants, not text: the database and JavaScript write timestamps
 * differently. */
export function isHiddenByPause(loggedAt: string, pausedAt: string | null | undefined): boolean {
  if (!pausedAt) return false;
  const logged = Date.parse(loggedAt);
  const paused = Date.parse(pausedAt);
  // An unreadable date can't be shown to be from before the pause.
  return !(logged < paused);
}

/** meal_logs rows with the hidden ones removed. */
export function withoutPausedMeals<T extends { logged_at: string }>(rows: T[], pausedAt: string | null | undefined): T[] {
  return pausedAt ? rows.filter((m) => !isHiddenByPause(m.logged_at, pausedAt)) : rows;
}
