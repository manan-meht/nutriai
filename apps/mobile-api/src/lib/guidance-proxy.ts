import { NextResponse, type NextRequest } from "next/server";

// Nutrition Guidance for the app, forwarded to the web app.
//
// Guidance's logic (screening, targets, the release gate, the one
// aggregation service, suggestions, habits, vitamins and minerals) lives in
// the main web app and isn't duplicated here: this app's copies of web code
// drift (see food-library.ts). Instead these routes forward to the web
// app's JSON API (src/app/api/mobile/guidance) with the caller's own
// bearer token, which the web app validates again and authorizes exactly
// as it does for its own pages.
//
//   GET  /adults/contacts/:id/guidance          -> GET  /api/mobile/guidance/state
//   POST /adults/contacts/:id/guidance/:op      -> POST /api/mobile/guidance/:op
//   (and the same under /gym/clients/:id/guidance)
//
// And for the tracked person themselves, signed in with a WhatsApp code
// (their bearer is an end-user session token, which the web app checks):
//
//   GET  /end-user/guidance                     -> GET  /api/mobile/guidance/me/state
//   POST /end-user/guidance/:op                 -> POST /api/mobile/guidance/me/:op
//
// Folded into the existing catch-all routes rather than new route files:
// each route file costs fixed Worker bundle size in this app. The end-user
// one has its own small file, since those catch-alls start by requiring an
// account's Supabase token. The whole bundle was about 290 KB gzipped with
// it (December 2026), far from any limit.

const WEB_ORIGIN = () => (process.env.GUIDANCE_API_ORIGIN || "https://tistrahealth.com").replace(/\/$/, "");

/** ["contacts", id, "guidance", ...op] (adults) or ["clients", id, "guidance", ...op] (gym). */
export function guidancePath(path: string[], collection: "contacts" | "clients"): { contactId: string; op: string[] } | null {
  if (path.length < 3 || path[0] !== collection || path[2] !== "guidance") return null;
  return { contactId: path[1], op: path.slice(3) };
}

/** Someone the caller tracks, by type and id; or `own`, the caller's own
 * Guidance, for an end-user session (the web app takes the person from the
 * session, so no id is sent). */
export type GuidanceTarget = { contactType: "adults" | "gym"; contactId: string; op: string[] } | { own: true; op: string[] };

export async function forwardGuidance(request: NextRequest, target: GuidanceTarget): Promise<Response> {
  const authorization = request.headers.get("authorization");
  if (!authorization) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  const headers = { authorization, "content-type": "application/json", accept: "application/json" };

  let upstream: Response;
  try {
    if (request.method === "GET") {
      if (target.op.length !== 0) return NextResponse.json({ error: "Not found" }, { status: 404 });
      const state =
        "own" in target ? "me/state" : `state?${new URLSearchParams({ type: target.contactType, id: target.contactId })}`;
      upstream = await fetch(`${WEB_ORIGIN()}/api/mobile/guidance/${state}`, { headers });
    } else {
      if (target.op.length !== 1) return NextResponse.json({ error: "Not found" }, { status: 404 });
      let body: Record<string, unknown> = {};
      try {
        const parsed = await request.json();
        if (parsed && typeof parsed === "object") body = parsed as Record<string, unknown>;
      } catch {
        // An empty body is fine for ops that take no input ("off").
      }
      const op = encodeURIComponent(target.op[0]);
      upstream = await fetch(`${WEB_ORIGIN()}/api/mobile/guidance/${"own" in target ? `me/${op}` : op}`, {
        method: "POST",
        headers,
        body: JSON.stringify("own" in target ? body : { ...body, type: target.contactType, id: target.contactId }),
      });
    }
  } catch {
    return NextResponse.json({ error: "Guidance is unavailable right now." }, { status: 502 });
  }
  const text = await upstream.text();
  return new NextResponse(text, {
    status: upstream.status,
    headers: { "content-type": upstream.headers.get("content-type") ?? "application/json", "cache-control": "no-store" },
  });
}
