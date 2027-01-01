import type { SupabaseClient } from "@supabase/supabase-js";

import { fetchSharingPauses } from "@nutriai/nutrition-core";

import type { GuidanceContactFacts } from "./authorization";

/**
 * When this person paused sharing, as it applies to whoever is looking: null
 * when they haven't, and null in their own view, which a pause never changes.
 *
 * `ownView` is the tracked person's own session. An account holder tracking
 * themselves is exempt by relationship instead (nutrition-core's sharing.ts).
 * Throws when the pause can't be read, so a failed check never shows the
 * meals it should have hidden.
 */
export async function sharingPauseFor(
  db: SupabaseClient,
  facts: Pick<GuidanceContactFacts, "contactId" | "relationshipType">,
  ownView: boolean
): Promise<string | null> {
  if (ownView) return null;
  const pauses = await fetchSharingPauses(db, [{ id: facts.contactId, relationship_type: facts.relationshipType }]);
  return pauses[facts.contactId] ?? null;
}
