import type { SupabaseClient } from "@supabase/supabase-js";
import type { ContactType } from "./otp";

/** Pausing hides what's logged from now on from whoever tracks this person
 * (nutrition-core's sharing.ts enforces it); resuming shares all of it
 * again. Pausing twice, say from two open tabs, keeps the first time:
 * moving it later would reveal the meals logged in between. */
export async function setSharingPaused(db: SupabaseClient, contactId: string, contactType: ContactType, paused: boolean): Promise<void> {
  if (paused && (await isSharingPaused(db, contactId))) return;
  const { error } = await db.from("end_user_access_settings").upsert({
    contact_id: contactId,
    contact_type: contactType,
    paused_at: paused ? new Date().toISOString() : null,
    updated_at: new Date().toISOString(),
  });
  // Said out loud: a pause that wasn't saved still shares every meal.
  if (error) throw new Error(`Couldn't save the sharing setting: ${error.message}`);
}

export async function requestRemoval(db: SupabaseClient, contactId: string, contactType: ContactType): Promise<void> {
  await db.from("end_user_access_settings").upsert({
    contact_id: contactId,
    contact_type: contactType,
    removal_requested_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });
}

export async function isSharingPaused(db: SupabaseClient, contactId: string): Promise<boolean> {
  const { data } = await db
    .from("end_user_access_settings")
    .select("paused_at")
    .eq("contact_id", contactId)
    .maybeSingle();
  return !!data?.paused_at;
}

/** Whether this contact has accepted the "Review your Tistra Health
 * access" consent screen at least once — shown after code verification
 * and before any dashboard access (see the participant login flow). */
export async function hasAcceptedConsent(db: SupabaseClient, contactId: string): Promise<boolean> {
  const { data } = await db
    .from("end_user_access_settings")
    .select("consent_accepted_at")
    .eq("contact_id", contactId)
    .maybeSingle();
  return !!data?.consent_accepted_at;
}

export async function acceptConsent(db: SupabaseClient, contactId: string, contactType: ContactType): Promise<void> {
  await db.from("end_user_access_settings").upsert({
    contact_id: contactId,
    contact_type: contactType,
    consent_accepted_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });
}
