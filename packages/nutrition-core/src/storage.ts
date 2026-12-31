import type { SupabaseClient } from "@supabase/supabase-js";

export const MEAL_PHOTOS_BUCKET = "meal-photos";

// Matches the public-URL shape Supabase's storage.from(bucket).getPublicUrl()
// produces: ".../storage/v1/object/public/meal-photos/<path>". Historical
// meal_logs.image_url/meal_submissions.image_url rows were stored this way
// while the bucket was public (see 0012_meal_photos.sql); new uploads store
// just the bare `<path>` going forward (see conversation-handler.ts's
// uploadMealPhoto). This lets one signed-URL helper handle both shapes
// without a backfill migration.
const PUBLIC_URL_MARKER = `/object/public/${MEAL_PHOTOS_BUCKET}/`;

/** Extracts the storage path from either a legacy full public URL or an
 * already-bare path. Exported mainly for testing. */
export function extractMealPhotoPath(value: string): string {
  const markerIndex = value.indexOf(PUBLIC_URL_MARKER);
  if (markerIndex === -1) return value;
  return value.slice(markerIndex + PUBLIC_URL_MARKER.length);
}

/** Turns a stored meal_logs.image_url/meal_submissions.image_url value
 * (legacy public URL or bare storage path) into a short-lived signed URL,
 * now that the meal-photos bucket is private (see
 * docs/FOOD_MODEL_IMPROVEMENT_AUDIT.md section F, gap #2 and
 * supabase/migrations/0040_private_meal_photos.sql). `admin` must be a
 * service-role client — signed-URL creation bypasses RLS/the bucket's
 * public flag entirely, matching this schema's existing convention of
 * service-role-only access to anything privacy-sensitive. Returns
 * undefined (never throws) for a null/empty value or a failed signing
 * call, so a missing/broken photo never blocks rendering the rest of a
 * meal.
 *
 * `expiresInSeconds` defaults to 1 hour — long enough for a dashboard page
 * load plus normal viewing, short enough that a leaked/cached link stops
 * working quickly. */
export async function resolveSignedMealPhotoUrl(
  admin: SupabaseClient,
  value: string | null | undefined,
  expiresInSeconds = 3600
): Promise<string | undefined> {
  if (!value) return undefined;
  const path = extractMealPhotoPath(value);
  const { data, error } = await admin.storage.from(MEAL_PHOTOS_BUCKET).createSignedUrl(path, expiresInSeconds);
  if (error || !data) return undefined;
  return data.signedUrl;
}

/** Batch form of resolveSignedMealPhotoUrl for mapping a list of meal rows
 * — signs every value in parallel rather than serially awaiting each one
 * in a loop. Preserves input order/length (one output entry per input,
 * `undefined` for any that had no value or failed to sign). */
export async function resolveSignedMealPhotoUrls(
  admin: SupabaseClient,
  values: Array<string | null | undefined>,
  expiresInSeconds = 3600
): Promise<Array<string | undefined>> {
  return Promise.all(values.map((v) => resolveSignedMealPhotoUrl(admin, v, expiresInSeconds)));
}

/** Paths signed per request by signMealPhotoBatch. */
const SIGN_BATCH_SIZE = 100;

/** Signs many meal photos with one storage request per 100, for callers
 * that hold a long history: resolveSignedMealPhotoUrls makes one request
 * per photo, and a Worker may only make so many per page. Same contract:
 * one entry per input, in order, never throws, and null for a value that
 * is empty, missing from storage, or failed to sign. */
export async function signMealPhotoBatch(
  admin: SupabaseClient,
  values: Array<string | null | undefined>,
  expiresInSeconds = 3600
): Promise<Array<string | null>> {
  const paths = [...new Set(values.filter((v): v is string => !!v).map(extractMealPhotoPath))];
  const batches: string[][] = [];
  for (let i = 0; i < paths.length; i += SIGN_BATCH_SIZE) batches.push(paths.slice(i, i + SIGN_BATCH_SIZE));

  const signed = new Map<string, string>();
  await Promise.all(
    batches.map(async (batch) => {
      try {
        const { data } = await admin.storage.from(MEAL_PHOTOS_BUCKET).createSignedUrls(batch, expiresInSeconds);
        for (const item of data ?? []) if (item.path && item.signedUrl) signed.set(item.path, item.signedUrl);
      } catch {
        // These meals show without their photos.
      }
    })
  );
  return values.map((v) => (v ? (signed.get(extractMealPhotoPath(v)) ?? null) : null));
}

export const CONTACT_AVATARS_BUCKET = "contact-avatars";

/** Turns a stored adults_contacts.photo_url value (always a bare storage
 * path — this bucket was private from the start, see
 * 0049_contact_avatars.sql, so there's no legacy public-URL shape to
 * detect/strip the way resolveSignedMealPhotoUrl has to). Same never-
 * throws/undefined-on-failure contract, so a missing/broken avatar never
 * blocks rendering the rest of a contact card — it just falls back to the
 * initials placeholder. */
export async function resolveSignedContactAvatarUrl(
  admin: SupabaseClient,
  photoUrl: string | null | undefined,
  expiresInSeconds = 3600
): Promise<string | undefined> {
  if (!photoUrl) return undefined;
  const { data, error } = await admin.storage.from(CONTACT_AVATARS_BUCKET).createSignedUrl(photoUrl, expiresInSeconds);
  if (error || !data) return undefined;
  return data.signedUrl;
}
