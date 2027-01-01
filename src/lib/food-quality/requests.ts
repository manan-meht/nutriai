import type { SupabaseClient } from "@supabase/supabase-js";

import type { GuidanceRequest } from "@/lib/guidance/request-actor";

import { setCoachDefault, setGoal, setGoalForClients } from "./goals";
import { loadFoodQualityOverview } from "./overview";
import { answerQuestion, correctFood, forgetFood, markReviewed } from "./review";
import { loadFoodQualityRange, loadFoodQualityView } from "./view";

// Every Food Quality request, once the caller is known. The web's server
// actions and the app's JSON API both end up here, like Guidance's
// (lib/guidance/requests.ts). What arrives is untyped; the services under
// this shape it, and check permission and availability on every call.

type Body = Record<string, unknown>;
type PersonHandler = (db: SupabaseClient, r: GuidanceRequest, contactId: string, body: Body) => Promise<unknown>;

const who = (r: GuidanceRequest, contactId: string) => ({ contactId, contactType: r.contactType, actor: r.actor });

/** About one person. */
export const FOOD_QUALITY_OPS = {
  "fq-view": (db, r, id) => loadFoodQualityView(db, who(r, id)),
  "fq-range": (db, r, id, b) => loadFoodQualityRange(db, { ...who(r, id), from: b.from, to: b.to }),
  "fq-goal": (db, r, id, b) => setGoal(db, { ...who(r, id), change: { targetPercentage: b.targetPercentage, enabled: b.enabled, clientCanEdit: b.clientCanEdit } }),
  "fq-answer": (db, r, id, b) => answerQuestion(db, { ...who(r, id), mealId: b.mealId, optionId: b.optionId }),
  "fq-correct": (db, r, id, b) => correctFood(db, { ...who(r, id), input: b }),
  "fq-reviewed": (db, r, id, b) => markReviewed(db, { ...who(r, id), mealId: b.mealId }),
  "fq-forget": (db, r, id, b) => forgetFood(db, { ...who(r, id), ruleId: b.ruleId }),
} satisfies Record<string, PersonHandler>;

/** About all of a coach's clients. Only a signed-in account gets here, and
 * what it can reach is its own clients. */
export const FOOD_QUALITY_COACH_OPS = {
  "fq-overview": (db, coachProfileId) => loadFoodQualityOverview(db, { coachProfileId }),
  "fq-default": (db, coachProfileId, b) => setCoachDefault(db, { coachProfileId, targetPercentage: b.targetPercentage, enabled: b.enabled, clientCanEdit: b.clientCanEdit }),
  "fq-bulk": (db, coachProfileId, b) =>
    setGoalForClients(db, { coachProfileId, clientIds: b.clientIds, change: { targetPercentage: b.targetPercentage, enabled: b.enabled, clientCanEdit: b.clientCanEdit } }),
} satisfies Record<string, (db: SupabaseClient, coachProfileId: string, body: Body) => Promise<unknown>>;
