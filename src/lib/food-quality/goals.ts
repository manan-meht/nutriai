import type { SupabaseClient } from "@supabase/supabase-js";

import { currentGoal, FOOD_QUALITY_CONFIG, parseTargetPercentage, type FoodQualityActionResult, type FoodQualityGoal } from "@nutriai/dashboard-core";

import { guidanceSubjectColumn, loadContactFacts } from "@/lib/guidance/activation";
import { localDate } from "@/lib/guidance/daily-totals";
import type { GuidanceActor, GuidanceContactType } from "@/lib/guidance/authorization";
import { subjectColumns } from "@/lib/nutrients/store";

import { foodQualityAvailable } from "./flags";
import { COACH_SWITCHES_MESSAGE, foodQualityAccess, LOCKED_MESSAGE } from "./permissions";
import { classifyRecentMeals } from "./record";
import { loadGoals, type Subject } from "./store";

// Setting targets. A change closes the open row and adds a new one, and
// nothing is ever overwritten, so the rows are also the history.

export const NOT_FOUND = { ok: false, kind: "not_found", message: "We couldn't find that." } as const;
export const UNAVAILABLE = { ok: false, kind: "unavailable", message: "Food Quality isn't available for this account yet." } as const;
export const WRITE_FAILED = { ok: false, kind: "write_failed", message: "We couldn't save that. Nothing was changed. Please try again." } as const;
const forbidden = (message: string) => ({ ok: false, kind: "forbidden", message }) as const;

export interface GoalChange {
  targetPercentage?: unknown;
  enabled?: unknown;
  clientCanEdit?: unknown;
}

export type GoalResult = FoodQualityActionResult<{ changed: boolean; goal: { targetPercentage: number; enabled: boolean; clientCanEdit: boolean } }>;

export async function setGoal(
  db: SupabaseClient,
  params: { contactId: string; contactType: GuidanceContactType; actor: GuidanceActor; change: GoalChange; origin?: FoodQualityGoal["origin"]; now?: Date; /** Large bulk changes leave this to each client's next visit (view.ts). */ classifyHistory?: boolean }
): Promise<GoalResult> {
  const facts = await loadContactFacts(db, params.contactId, params.contactType);
  if (!facts) return NOT_FOUND;
  const subject: Subject = { contactType: params.contactType, contactId: facts.contactId };

  let goals: FoodQualityGoal[];
  try {
    // Ownership first: a stranger learns nothing, not even whether it's on.
    if (!foodQualityAccess(params.actor, facts, null)) return NOT_FOUND;
    if (!(await foodQualityAvailable(db, facts.caregiverId))) return UNAVAILABLE;
    goals = await loadGoals(db, subject);
  } catch {
    return WRITE_FAILED;
  }
  const open = currentGoal(goals);
  const { role, permissions } = foodQualityAccess(params.actor, facts, open)!;

  const { change } = params;
  const next = {
    targetPercentage: open?.targetPercentage ?? FOOD_QUALITY_CONFIG.defaultTargetPercentage,
    // Choosing a target for someone who has never had one switches it on.
    enabled: open?.enabled ?? true,
    // A coach's target starts locked; everyone else's has nothing to lock.
    clientCanEdit: open?.clientCanEdit ?? facts.relationshipType !== "coach_client",
  };
  if (change.targetPercentage !== undefined) {
    const parsed = parseTargetPercentage(change.targetPercentage);
    if (!parsed.ok) return { ok: false, kind: "invalid", message: parsed.message };
    next.targetPercentage = parsed.value;
  }
  if (typeof change.enabled === "boolean") next.enabled = change.enabled;
  if (typeof change.clientCanEdit === "boolean") next.clientCanEdit = change.clientCanEdit;

  // Compared with what's in force, so sending an unchanged field along with
  // an allowed one isn't refused.
  const switching = next.enabled !== (open?.enabled ?? false);
  if (switching && !permissions.enable) return forbidden(COACH_SWITCHES_MESSAGE);
  if (next.targetPercentage !== open?.targetPercentage && !permissions.setTarget) return forbidden(LOCKED_MESSAGE);
  if (typeof change.clientCanEdit === "boolean" && next.clientCanEdit !== (open?.clientCanEdit ?? null) && !permissions.lock) {
    return forbidden("Only a coach can decide that, for their own client.");
  }
  if (open && !switching && next.targetPercentage === open.targetPercentage && next.clientCanEdit === open.clientCanEdit) return { ok: true, changed: false, goal: next };

  const now = params.now ?? new Date();
  const today = localDate(now.toISOString(), facts.timezone);
  // After travelling west, "today" can be before the open target started.
  const from = open && open.effectiveFrom > today ? open.effectiveFrom : today;
  const column = guidanceSubjectColumn(params.contactType);

  if (open) {
    const { error } = await db.from("food_quality_goals").update({ effective_to: from, updated_at: now.toISOString() }).eq("id", open.id).eq(column, facts.contactId).is("effective_to", null);
    if (error) return failed("closing the target", error);
  }
  const { error } = await db.from("food_quality_goals").insert({
    ...subjectColumns(subject),
    target_percentage: next.targetPercentage,
    enabled: next.enabled,
    client_can_edit: next.clientCanEdit,
    set_by: role,
    set_by_profile_id: params.actor.kind === "caregiver" ? params.actor.profileId : null,
    origin: params.origin ?? "individual",
    effective_from: from,
    created_at: now.toISOString(),
  });
  if (error) {
    // Leave the previous target in force rather than none.
    if (open) await db.from("food_quality_goals").update({ effective_to: null }).eq("id", open.id);
    return failed("writing the target", error);
  }

  if (next.enabled && switching && params.classifyHistory !== false) await classifyRecentMeals(db, subject, { timezone: facts.timezone, now });
  return { ok: true, changed: true, goal: next };
}

function failed(step: string, error: { code?: string }): typeof WRITE_FAILED {
  console.error(`[food-quality] ${step} failed:`, error.code ?? "unknown");
  return WRITE_FAILED;
}

// ---- Coaches: the default for new clients, and several clients at once -----

/** Sets the default for clients added from now on. Nobody's existing target
 * changes. */
export async function setCoachDefault(
  db: SupabaseClient,
  params: { coachProfileId: string; targetPercentage: unknown; enabled: unknown; clientCanEdit: unknown; now?: Date }
): Promise<FoodQualityActionResult> {
  if (!(await foodQualityAvailable(db, params.coachProfileId))) return UNAVAILABLE;
  const parsed = parseTargetPercentage(params.targetPercentage);
  if (!parsed.ok) return { ok: false, kind: "invalid", message: parsed.message };
  const { error } = await db.from("food_quality_coach_defaults").upsert(
    {
      coach_profile_id: params.coachProfileId,
      target_percentage: parsed.value,
      enabled: params.enabled !== false,
      client_can_edit: params.clientCanEdit === true,
      updated_at: (params.now ?? new Date()).toISOString(),
    },
    { onConflict: "coach_profile_id" }
  );
  return error ? failed("saving the default", error) : { ok: true };
}

const BULK_LIMIT = 100;

/** Gives the chosen clients one target. Each goes through setGoal, so a
 * client who isn't this coach's is refused like anywhere else, and each
 * previous target stays in that client's history. */
export async function setGoalForClients(
  db: SupabaseClient,
  params: { coachProfileId: string; clientIds: unknown; change: GoalChange; now?: Date }
): Promise<FoodQualityActionResult<{ updated: number; unchanged: number; failed: number }>> {
  const ids = Array.isArray(params.clientIds) ? [...new Set(params.clientIds.filter((i): i is string => typeof i === "string"))] : [];
  if (ids.length === 0) return { ok: false, kind: "invalid", message: "Choose at least one client." };
  if (ids.length > BULK_LIMIT) return { ok: false, kind: "invalid", message: `Choose up to ${BULK_LIMIT} clients at a time.` };
  if (params.change.targetPercentage !== undefined) {
    const parsed = parseTargetPercentage(params.change.targetPercentage);
    if (!parsed.ok) return { ok: false, kind: "invalid", message: parsed.message };
  }
  const out = { updated: 0, unchanged: 0, failed: 0 };
  for (let i = 0; i < ids.length; i += 5) {
    const results = await Promise.all(
      ids.slice(i, i + 5).map((contactId) =>
        setGoal(db, { contactId, contactType: "gym", actor: { kind: "caregiver", profileId: params.coachProfileId }, change: params.change, origin: "bulk", now: params.now, classifyHistory: ids.length <= 30 })
      )
    );
    for (const r of results) out[!r.ok ? "failed" : r.changed ? "updated" : "unchanged"]++;
  }
  return { ok: true, ...out };
}
