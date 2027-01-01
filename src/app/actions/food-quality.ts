"use server";

import type { FoodQualityActionResult } from "@nutriai/dashboard-core";

import { FOOD_QUALITY_COACH_OPS, FOOD_QUALITY_OPS } from "@/lib/food-quality/requests";
import { resolveGuidanceActor, type GuidanceSurface } from "@/lib/guidance/request-actor";
import { createServiceClient } from "@/lib/supabase/server";

// The web's front door to Food Quality. Finds the caller from the session
// cookie, then runs the same handlers as the mobile app's JSON API
// (lib/food-quality/requests.ts), which check permission on every call.
//
// The service client is needed because the Food Quality tables are closed to
// everyone else (migration 0072).

const NOT_SIGNED_IN = { ok: false, kind: "forbidden", message: "Your session has ended. Please sign in again." } as const;
const FAILED = { ok: false, kind: "write_failed", message: "Something went wrong. Please try again." } as const;
const UNKNOWN_OP = { ok: false, kind: "invalid", message: "Something went wrong. Please try again." } as const;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

async function attempt(op: string, run: () => Promise<unknown>): Promise<unknown> {
  try {
    return await run();
  } catch (err) {
    console.error(`[food-quality] ${op} failed:`, err instanceof Error ? err.message : "unknown");
    return FAILED;
  }
}

/** Anything about one person. `op` is one of FOOD_QUALITY_OPS. */
export async function foodQualityAction<T = object>(surface: GuidanceSurface, contactId: string, op: string, input: unknown): Promise<FoodQualityActionResult<T>> {
  if (!Object.hasOwn(FOOD_QUALITY_OPS, op)) return UNKNOWN_OP;
  // A coach's client has their own progress page too, and may see this on it.
  const request = await resolveGuidanceActor(surface, { coachClients: true });
  if (!request) return NOT_SIGNED_IN;
  const handler = FOOD_QUALITY_OPS[op as keyof typeof FOOD_QUALITY_OPS];
  return (await attempt(op, () => handler(createServiceClient(), request, contactId, isObject(input) ? input : {}))) as FoodQualityActionResult<T>;
}

/** Anything about all of a coach's clients. */
export async function foodQualityCoachAction<T = object>(op: string, input: unknown): Promise<FoodQualityActionResult<T>> {
  if (!Object.hasOwn(FOOD_QUALITY_COACH_OPS, op)) return UNKNOWN_OP;
  const request = await resolveGuidanceActor("coach");
  if (request?.actor.kind !== "caregiver") return NOT_SIGNED_IN;
  const { profileId } = request.actor;
  const handler = FOOD_QUALITY_COACH_OPS[op as keyof typeof FOOD_QUALITY_COACH_OPS];
  return (await attempt(op, () => handler(createServiceClient(), profileId, isObject(input) ? input : {}))) as FoodQualityActionResult<T>;
}
