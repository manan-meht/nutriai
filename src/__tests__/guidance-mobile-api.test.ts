// The mobile app's Guidance API (src/app/api/mobile/guidance): it identifies
// the caller from the Supabase access token, shows nothing to anyone who
// may not see the person, and runs the web's own request code.

const mockFlags = { guidance: true };
jest.mock("@/lib/billing/feature-flags", () =>
  Object.defineProperty({ ...jest.requireActual("@/lib/billing/feature-flags") }, "GUIDANCE_ENABLED", {
    get: () => mockFlags.guidance,
    enumerable: true,
  })
);

const mockUsers: Record<string, string> = { "token-manan": "profile-manan", "token-stranger": "profile-stranger" };
jest.mock("@supabase/supabase-js", () => ({
  ...jest.requireActual("@supabase/supabase-js"),
  createClient: () => ({
    auth: {
      getUser: async (token: string) =>
        mockUsers[token] ? { data: { user: { id: mockUsers[token] } }, error: null } : { data: { user: null }, error: { message: "bad" } },
    },
  }),
}));

// End-user (WhatsApp code) sessions, by token. Kamlesh's family contact and
// Ravi, a coach's client.
const mockSessions: Record<string, { contactId: string; contactType: "adults" | "gym" }> = {
  "session-kamlesh": { contactId: "contact-kamlesh", contactType: "adults" },
  "session-ravi": { contactId: "client-ravi", contactType: "gym" },
};
jest.mock("@nutriai/end-user-core", () => ({
  ...jest.requireActual("@nutriai/end-user-core"),
  validateEndUserSessionToken: async (_db: unknown, token: string) => mockSessions[token] ?? null,
}));

let mockDb: unknown;
jest.mock("@/lib/supabase/server", () => ({ createServiceClient: () => mockDb }));

import { NextRequest } from "next/server";

import { GET, POST } from "@/app/api/mobile/guidance/[...op]/route";

import { makeGuidanceDb, type GuidanceRows } from "./helpers/guidance-db";

const TZ = "Asia/Kolkata";
const KAMLESH = "contact-kamlesh";

function rows(mode: "tracking" | "guidance"): GuidanceRows {
  return {
    adults_contacts: [
      { id: KAMLESH, caregiver_id: "profile-manan", relationship_type: "family_caregiver", timezone: TZ, full_name: "Kamlesh Mehta", age: 64 },
    ],
    gym_clients: [],
    nutrition_policy_versions: [{ version: "v1-mifflin-2026-10", status: "unreviewed" }],
    nutrition_guidance:
      mode === "guidance"
        ? [{ id: "g1", adults_contact_id: KAMLESH, mode: "guidance", activated_at: "2026-11-01T04:00:00Z", activated_via: "caregiver" }]
        : [],
    nutrition_guidance_screening: [],
    nutrition_targets:
      mode === "guidance"
        ? [
            {
              id: "t1",
              adults_contact_id: KAMLESH,
              effective_from: "2026-11-01",
              effective_to: null,
              policy_version: "v1-mifflin-2026-10",
              calories_kcal: 1436,
              protein_g: 95,
              carbs_g: 170,
              fat_g: 48,
              fiber_g: 25,
              explanation: "x",
            },
          ]
        : [],
    meal_logs: [],
  };
}

const get = (token: string | null, query: string) =>
  GET(new NextRequest(`http://localhost/api/mobile/guidance/state?${query}`, { headers: token ? { authorization: `Bearer ${token}` } : {} }), {
    params: Promise.resolve({ op: ["state"] }),
  });
const post = (token: string | null, op: string, body: unknown) =>
  POST(
    new NextRequest(`http://localhost/api/mobile/guidance/${op}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ op: [op] }) }
  );

beforeEach(() => {
  mockFlags.guidance = true;
});

describe("GET state", () => {
  it("needs a valid token", async () => {
    mockDb = makeGuidanceDb(rows("guidance"));
    expect((await get(null, `type=adults&id=${KAMLESH}`)).status).toBe(401);
    expect((await get("token-forged", `type=adults&id=${KAMLESH}`)).status).toBe(401);
  });

  it("shows the owner the setup when Guidance is off, and the dashboard when it's on", async () => {
    mockDb = makeGuidanceDb(rows("tracking"));
    const off = await get("token-manan", `type=adults&id=${KAMLESH}`);
    expect(off.status).toBe(200);
    const offBody = await off.json();
    expect(offBody.view.kind).toBe("setup");
    expect(offBody.dashboard).toBeNull();

    mockDb = makeGuidanceDb(rows("guidance"));
    const on = await (await get("token-manan", `type=adults&id=${KAMLESH}`)).json();
    expect(on.view).toMatchObject({ kind: "active", canReturnToTracking: true });
    expect(on.dashboard).toMatchObject({ timezone: TZ, isPreviewOnly: true });
    expect(on.dashboard.nextSteps).toBeTruthy();
  });

  it("tells a stranger nothing, not even that the person exists", async () => {
    mockDb = makeGuidanceDb(rows("guidance"));
    const r = await get("token-stranger", `type=adults&id=${KAMLESH}`);
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual({ error: "not_found" });
  });

  it("rejects a malformed request", async () => {
    mockDb = makeGuidanceDb(rows("guidance"));
    expect((await get("token-manan", `type=nope&id=${KAMLESH}`)).status).toBe(400);
  });
});

describe("POST ops", () => {
  it("runs the web's own request code as the signed-in owner", async () => {
    const data = rows("guidance");
    mockDb = makeGuidanceDb(data);
    const off = await post("token-manan", "off", { type: "adults", id: KAMLESH });
    expect(await off.json()).toMatchObject({ ok: true, mode: "tracking" });
    expect(data.nutrition_guidance[0]).toMatchObject({ mode: "tracking" });
  });

  it("refuses a stranger through the services' own checks, and unknown ops", async () => {
    const data = rows("guidance");
    mockDb = makeGuidanceDb(data);
    expect(await (await post("token-stranger", "off", { type: "adults", id: KAMLESH })).json()).toMatchObject({ ok: false, kind: "forbidden" });
    expect(data.nutrition_guidance[0]).toMatchObject({ mode: "guidance" });
    expect((await post("token-manan", "delete-everything", { type: "adults", id: KAMLESH })).status).toBe(404);
    expect((await post(null, "off", { type: "adults", id: KAMLESH })).status).toBe(401);
  });
});

describe("the tracked person's own Guidance (me/), signed in with a WhatsApp code", () => {
  const RAVI = "client-ravi";

  /** Kamlesh as before, plus Ravi, a coach's client, with Guidance on. */
  function ownRows(): GuidanceRows {
    const data = rows("guidance");
    data.gym_clients = [{ id: RAVI, trainer_id: "profile-coach", relationship_type: "coach_client", timezone: TZ, full_name: "Ravi" }];
    data.nutrition_guidance.push({ id: "g2", gym_client_id: RAVI, mode: "guidance", activated_at: "2026-11-01T04:00:00Z", activated_via: "coach" });
    data.nutrition_targets.push({ ...data.nutrition_targets[0], id: "t2", adults_contact_id: null, gym_client_id: RAVI });
    return data;
  }

  const getOwn = (token: string | null, query = "") =>
    GET(new NextRequest(`http://localhost/api/mobile/guidance/me/state${query}`, { headers: token ? { authorization: `Bearer ${token}` } : {} }), {
      params: Promise.resolve({ op: ["me", "state"] }),
    });
  const postOwn = (token: string | null, op: string, body: unknown) =>
    POST(
      new NextRequest(`http://localhost/api/mobile/guidance/me/${op}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ op: ["me", op] }) }
    );

  it("needs a valid session token; an account's token isn't one", async () => {
    mockDb = makeGuidanceDb(ownRows());
    expect((await getOwn(null)).status).toBe(401);
    expect((await getOwn("session-forged")).status).toBe(401);
    expect((await getOwn("token-manan")).status).toBe(401);
    expect((await postOwn("token-manan", "skip", {})).status).toBe(401);
  });

  it("shows a coach's client their own Guidance, which stays on", async () => {
    mockDb = makeGuidanceDb(ownRows());
    const r = await getOwn("session-ravi");
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.view).toMatchObject({ kind: "active", person: { isSelf: true }, activatedVia: "coach", canReturnToTracking: false, adjust: null });
    expect(body.dashboard).toMatchObject({ timezone: TZ });
    expect(body.dashboard.nextSteps).toBeTruthy();
  });

  it("takes the person from the session, never from the request", async () => {
    const data = ownRows();
    mockDb = makeGuidanceDb(data);
    // Ravi's session naming Kamlesh still gets Ravi.
    const r = await (await getOwn("session-ravi", `?type=adults&id=${KAMLESH}`)).json();
    expect(r.view).toMatchObject({ kind: "active", activatedVia: "coach" });
    // Kamlesh's session turning "Ravi's" Guidance off turns off Kamlesh's own.
    const off = await postOwn("session-kamlesh", "off", { type: "gym", id: RAVI });
    expect(await off.json()).toMatchObject({ ok: true, mode: "tracking" });
    expect(data.nutrition_guidance.find((g) => g.id === "g1")).toMatchObject({ mode: "tracking" });
    expect(data.nutrition_guidance.find((g) => g.id === "g2")).toMatchObject({ mode: "guidance" });
  });

  it("lets a family contact turn it off, and keeps a coach's client in Guidance", async () => {
    const data = ownRows();
    mockDb = makeGuidanceDb(data);
    expect(await (await postOwn("session-ravi", "off", {})).json()).toMatchObject({ ok: false });
    expect(data.nutrition_guidance.find((g) => g.id === "g2")).toMatchObject({ mode: "guidance" });

    expect(await (await postOwn("session-kamlesh", "off", {})).json()).toMatchObject({ ok: true, mode: "tracking" });
    const after = await (await getOwn("session-kamlesh")).json();
    expect(after.view.kind).toBe("setup");
    expect(after.dashboard).toBeNull();
  });

  it("offers no setup or target changes on this path", async () => {
    mockDb = makeGuidanceDb(ownRows());
    for (const op of ["propose", "confirm", "adjust", "delete-everything"]) {
      expect((await postOwn("session-ravi", op, {})).status).toBe(404);
    }
  });

  // Food Quality answers on the same routes (src/lib/food-quality).
  describe("Food Quality", () => {
    beforeEach(() => {
      process.env.FOOD_QUALITY_ENABLED = "true";
      mockUsers["token-coach"] = "profile-coach";
    });
    afterEach(() => {
      delete process.env.FOOD_QUALITY_ENABLED;
      delete mockUsers["token-coach"];
    });
    const json = async (r: Promise<Response>) => (await r).json();

    it("is set by the coach, seen by their client, and held to the lock", async () => {
      const data = ownRows();
      mockDb = makeGuidanceDb(data);
      expect(await json(post("token-coach", "fq-goal", { type: "gym", id: RAVI, targetPercentage: 12 }))).toMatchObject({ ok: true, goal: { targetPercentage: 12 } });
      expect(await json(postOwn("session-ravi", "fq-view", {}))).toMatchObject({ ok: true, view: { state: "on", goal: { targetPercentage: 12 }, permissions: { setTarget: false } } });
      expect(await json(postOwn("session-ravi", "fq-goal", { targetPercentage: 50 }))).toMatchObject({ ok: false, kind: "forbidden" });
      expect(await json(post("token-stranger", "fq-view", { type: "gym", id: RAVI }))).toMatchObject({ ok: false, kind: "not_found" });
      expect(data.food_quality_goals).toHaveLength(1);
    });

    it("gives a coach their own clients only, whatever id is sent", async () => {
      mockDb = makeGuidanceDb(ownRows());
      expect(await json(post("token-coach", "fq-overview", { type: "gym", id: "all" }))).toMatchObject({ ok: true, overview: { clients: [{ clientId: RAVI }] } });
      expect(await json(post("token-stranger", "fq-overview", { type: "gym", id: RAVI }))).toMatchObject({ ok: true, overview: { clients: [] } });
      expect((await post(null, "fq-overview", { type: "gym", id: "all" })).status).toBe(401);
      // A client's own session has no way to the coach's table.
      expect((await postOwn("session-ravi", "fq-overview", {})).status).toBe(404);
    });

    it("says it isn't available while it's switched off", async () => {
      delete process.env.FOOD_QUALITY_ENABLED;
      mockDb = makeGuidanceDb(ownRows());
      expect(await json(post("token-coach", "fq-view", { type: "gym", id: RAVI }))).toMatchObject({ ok: false, kind: "unavailable" });
    });
  });
});
