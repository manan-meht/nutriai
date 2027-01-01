import { validateEndUserSessionToken } from "@nutriai/end-user-core";
import { createClient } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";

import { FOOD_QUALITY_COACH_OPS, FOOD_QUALITY_OPS } from "@/lib/food-quality/requests";
import type { GuidanceContactType } from "@/lib/guidance/authorization";
import type { GuidanceRequest } from "@/lib/guidance/request-actor";
import {
  addSupplementRequest,
  adjustTargetsRequest,
  answerClarificationRequest,
  cancelPlanRequest,
  chooseHabitRequest,
  confirmGuidanceRequest,
  confirmPlannedMealRequest,
  planMealRequest,
  proposeGuidanceRequest,
  returnToTrackingRequest,
  setMealSkippedRequest,
  setSupplementTakenRequest,
  stopSupplementRequest,
} from "@/lib/guidance/requests";
import { loadGuidanceDashboard, loadGuidanceView } from "@/lib/guidance/view";
import { createServiceClient } from "@/lib/supabase/server";

// Guidance for the mobile app, as JSON. The app reaches it through
// nutriai-mobile-api (its .../guidance/... routes forward here), so the app
// runs the same Guidance code as the web: the same gates, the same
// aggregation, the same suggestions.
//
// The caller is a signed-in account holder (family caregiver, coach, or
// someone tracking themselves), identified by the Supabase access token in
// `Authorization: Bearer`, validated against Supabase Auth on every call.
// From there it's the web's own path: lib/guidance/requests.ts, whose
// services check permission, the release gate and that Guidance is on.
//
//   GET  state?type=adults|gym&id=<contact id>   what the app shows
//   POST <op>  { type, id, ...input }             propose, confirm, off,
//        adjust, plan, cancel-plan, confirm-plan, skip, habit, clarify,
//        supplement-add, supplement-taken, supplement-stop
//
// The tracked person themselves, signed in to the app with a WhatsApp code
// rather than an account, reaches their own Guidance under me/. Their
// bearer is an end-user session token (end_user_sessions, the same one the
// app's /end-user/dashboard uses), and the person is the session's, never
// one named in the request:
//
//   GET  me/state
//   POST me/<op>  { ...input }   the day-to-day ops and off. Not propose,
//        confirm or adjust: the app offers no setup on that screen, and a
//        coach client's numbers are their coach's to set.
//
// Food Quality (lib/food-quality) answers here too, as POST fq-* ops, so it
// needs no route file of its own (each costs over half a megabyte of Worker
// bundle). It works in Tracking as well as Guidance. Its three ops about all
// of a coach's clients take their clients from the account, and ignore the id
// in the request.

export const dynamic = "force-dynamic";

const bearer = (request: NextRequest) => request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1] ?? null;

async function caller(request: NextRequest): Promise<string | null> {
  const token = bearer(request);
  if (!token) return null;
  const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false },
  });
  const { data, error } = await supabase.auth.getUser(token);
  return error || !data.user ? null : data.user.id;
}

/** The tracked person, from an end-user session token. */
async function endUserCaller(request: NextRequest): Promise<(GuidanceRequest & { contactId: string }) | null> {
  const token = bearer(request);
  if (!token) return null;
  const session = await validateEndUserSessionToken(createServiceClient(), token);
  if (!session || (session.contactType !== "adults" && session.contactType !== "gym")) return null;
  return {
    actor: { kind: "end_user_session", contactId: session.contactId },
    contactType: session.contactType,
    contactId: session.contactId,
  };
}

function contactTypeOf(value: unknown): GuidanceContactType | null {
  return value === "adults" || value === "gym" ? value : null;
}

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(request: NextRequest, { params }: { params: Promise<{ op: string[] }> }) {
  const { op } = await params;
  if (op.join("/") === "me/state") return getOwnState(request);
  if (op.join("/") !== "state") return json({ error: "not_found" }, 404);
  const profileId = await caller(request);
  if (!profileId) return json({ error: "unauthorized" }, 401);
  const contactType = contactTypeOf(request.nextUrl.searchParams.get("type"));
  const contactId = request.nextUrl.searchParams.get("id");
  if (!contactType || !contactId) return json({ error: "bad_request" }, 400);

  const db = createServiceClient();
  const actor = { kind: "caregiver" as const, profileId };
  // The view answers "may this caller see this person at all": a stranger
  // gets not_found, and nothing else is loaded for them.
  const view = await loadGuidanceView(db, { contactId, contactType, actor });
  if (view.kind === "not_found") return json({ error: "not_found" }, 404);
  const dashboard = view.kind === "active" ? await loadGuidanceDashboard(db, { contactId, contactType }) : null;
  return json({ view, dashboard });
}

async function getOwnState(request: NextRequest) {
  const own = await endUserCaller(request);
  if (!own) return json({ error: "unauthorized" }, 401);
  const db = createServiceClient();
  const view = await loadGuidanceView(db, { contactId: own.contactId, contactType: own.contactType, actor: own.actor });
  if (view.kind === "not_found") return json({ error: "not_found" }, 404);
  const dashboard =
    view.kind === "active"
      ? await loadGuidanceDashboard(db, { contactId: own.contactId, contactType: own.contactType, ownView: true })
      : null;
  return json({ view, dashboard });
}

type Handler = (db: ReturnType<typeof createServiceClient>, r: GuidanceRequest, contactId: string, body: Record<string, unknown>) => Promise<unknown>;

const OPS: Record<string, Handler> = {
  ...FOOD_QUALITY_OPS,
  propose: (db, r, id, b) => proposeGuidanceRequest(db, r, id, b.answers),
  confirm: (db, r, id, b) => confirmGuidanceRequest(db, r, id, b.answers),
  off: (db, r, id) => returnToTrackingRequest(db, r, id),
  adjust: (db, r, id, b) => adjustTargetsRequest(db, r, id, b.targets, b.note),
  plan: (db, r, id, b) => planMealRequest(db, r, id, b.optionId),
  "cancel-plan": (db, r, id, b) => cancelPlanRequest(db, r, id, b.planId),
  "confirm-plan": (db, r, id, b) => confirmPlannedMealRequest(db, r, id, b.planId),
  skip: (db, r, id, b) => setMealSkippedRequest(db, r, id, b),
  habit: (db, r, id, b) => chooseHabitRequest(db, r, id, b),
  clarify: (db, r, id, b) => answerClarificationRequest(db, r, id, b),
  "supplement-add": (db, r, id, b) => addSupplementRequest(db, r, id, b),
  "supplement-taken": (db, r, id, b) => setSupplementTakenRequest(db, r, id, b),
  "supplement-stop": (db, r, id, b) => stopSupplementRequest(db, r, id, b.scheduleId),
};

/** What the tracked person may do from their own code-signed-in screen. */
const OWN_OPS = new Set([
  ...Object.keys(FOOD_QUALITY_OPS),
  "off",
  "plan",
  "cancel-plan",
  "confirm-plan",
  "skip",
  "habit",
  "clarify",
  "supplement-add",
  "supplement-taken",
  "supplement-stop",
]);

async function readBody(request: NextRequest): Promise<Record<string, unknown> | null> {
  try {
    const parsed = await request.json();
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return null;
  }
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ op: string[] }> }) {
  const { op } = await params;
  if (op.length === 2 && op[0] === "me") {
    const handler = OWN_OPS.has(op[1]) ? OPS[op[1]] : undefined;
    if (!handler) return json({ error: "not_found" }, 404);
    const own = await endUserCaller(request);
    if (!own) return json({ error: "unauthorized" }, 401);
    const body = await readBody(request);
    if (!body) return json({ error: "bad_request" }, 400);
    const { contactId, ...ownRequest } = own;
    return json(await handler(createServiceClient(), ownRequest, contactId, body));
  }
  const name = op.join("/");
  const handler = Object.hasOwn(OPS, name) ? OPS[name] : undefined;
  const coachHandler = Object.hasOwn(FOOD_QUALITY_COACH_OPS, name) ? FOOD_QUALITY_COACH_OPS[name as keyof typeof FOOD_QUALITY_COACH_OPS] : undefined;
  if (!handler && !coachHandler) return json({ error: "not_found" }, 404);
  const profileId = await caller(request);
  if (!profileId) return json({ error: "unauthorized" }, 401);
  const body = await readBody(request);
  if (!body) return json({ error: "bad_request" }, 400);
  if (coachHandler) return json(await coachHandler(createServiceClient(), profileId, body));
  if (!handler) return json({ error: "not_found" }, 404);
  const contactType = contactTypeOf(body.type);
  if (!contactType || typeof body.id !== "string") return json({ error: "bad_request" }, 400);
  const result = await handler(createServiceClient(), { actor: { kind: "caregiver", profileId }, contactType }, body.id, body);
  return json(result);
}
