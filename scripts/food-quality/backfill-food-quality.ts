/**
 * Classifies meals logged before Food Quality was switched on, from the foods
 * already stored with each meal. No model calls, no photo re-reads, so no AI
 * cost. See src/lib/food-quality/backfill.ts.
 *
 * Dry run by default: it reads, classifies in memory and prints counts, and
 * writes nothing. Writing needs --write. Covers the last 30 days unless told
 * otherwise, at most 1,000 meals per run, newest first. Meals that already
 * have a classification are skipped, so re-run to continue.
 * Prints counts only, never food names or anyone's details.
 *
 * Needs migration 0072 applied to the target database.
 *
 *   NEXT_PUBLIC_SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
 *   npx tsx scripts/food-quality/backfill-food-quality.ts \
 *     [--contact <adults_contacts id> | --client <gym_clients id>] \
 *     [--days 30] [--limit 200] [--reclassify] [--write]
 *
 * Without --contact or --client it covers everyone who has Food Quality on.
 * --reclassify also redoes meals from an older framework version; every
 * correction is kept.
 */
import { createClient } from "@supabase/supabase-js";

import { backfillFoodQuality } from "../../src/lib/food-quality/backfill";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY");
  const days = Number(arg("days") ?? 30);
  const limit = Number(arg("limit") ?? 200);
  if (!Number.isFinite(days) || !Number.isFinite(limit)) throw new Error("--days and --limit must be numbers");
  const contact = arg("contact");
  const client = arg("client");
  const dryRun = !process.argv.includes("--write");
  const result = await backfillFoodQuality(createClient(url, key, { auth: { persistSession: false } }), {
    dryRun,
    days,
    limit,
    reclassify: process.argv.includes("--reclassify"),
    subject: contact ? { contactType: "adults", contactId: contact } : client ? { contactType: "gym", contactId: client } : undefined,
  });
  console.log(JSON.stringify(result, null, 2));
  if (dryRun) console.log("Dry run: nothing written. Add --write to store these classifications.");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : "backfill failed");
  process.exit(1);
});
