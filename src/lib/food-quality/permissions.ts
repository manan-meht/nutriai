import type { FoodQualityGoal, FoodQualityPermissions, GoalSetBy } from "@nutriai/dashboard-core";

import { authorizeGuidanceActivation, type GuidanceActor, type GuidanceContactFacts } from "@/lib/guidance/authorization";

// Who may do what with someone's Food Quality target and classifications.
//
//   Tracking yourself       everything.
//   Family caregiver        everything for the person they track, who can
//                           also change it themselves. There is no lock:
//                           that's a professional's call.
//   Coach                   everything for their own clients, including
//                           whether the client may change the target.
//   Coach client            sees it all, and corrects foods. Changes the
//                           percentage only while the coach allows it, and
//                           never switches tracking on or off.
//
// Pure, like authorization.ts, whose ownership rule it builds on: a coach
// gets nothing for a client who isn't theirs.

export type FoodQualityAccess = { role: GoalSetBy; permissions: FoodQualityPermissions };

export const LOCKED_MESSAGE = "Your coach has set this target. Ask them if you'd like to change it.";
export const COACH_SWITCHES_MESSAGE = "Your coach decides whether Food Quality is on. Ask them if you'd like to change it.";

export function foodQualityAccess(actor: GuidanceActor, facts: GuidanceContactFacts, goal: Pick<FoodQualityGoal, "enabled" | "clientCanEdit"> | null): FoodQualityAccess | null {
  const access = authorizeGuidanceActivation(actor, facts);
  if (!access.allowed) return null;

  const coached = facts.relationshipType === "coach_client";
  if (actor.kind === "caregiver") {
    const role: GoalSetBy = coached ? "coach" : facts.relationshipType === "self" ? "self" : "caregiver";
    return { role, permissions: { setTarget: true, enable: true, lock: coached, correct: true, review: coached } };
  }
  return {
    // Someone tracking themselves is the same person on WhatsApp.
    role: facts.relationshipType === "self" ? "self" : "person",
    permissions: {
      setTarget: coached ? goal?.enabled === true && goal.clientCanEdit : true,
      enable: !coached,
      lock: false,
      correct: true,
      review: false,
    },
  };
}
