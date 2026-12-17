import type { NextRequest } from "next/server";
import { forwardGuidance } from "@/lib/guidance-proxy";

export const runtime = "edge";

// The tracked person's own Nutrition Guidance, for the app's code-signed-in
// dashboard (app/end-user/dashboard.tsx):
//
//   GET  /end-user/guidance        what the app shows
//   POST /end-user/guidance/:op    plan, skip, habit, off, ...
//
// Forwarded to the web app, which validates the end-user session token and
// takes the person from the session. See lib/guidance-proxy.ts.
type Params = { params: Promise<{ op?: string[] }> };

export async function GET(request: NextRequest, { params }: Params) {
  const { op = [] } = await params;
  return forwardGuidance(request, { own: true, op });
}

export async function POST(request: NextRequest, { params }: Params) {
  const { op = [] } = await params;
  return forwardGuidance(request, { own: true, op });
}
