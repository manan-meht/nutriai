// "Pause sharing", end to end on fakes: what a coach or a family caregiver
// can see of someone who has paused. The rule itself is nutrition-core's
// sharing.ts; these tests go through each place that hands a person's meals
// to someone else, because a new one that skips the rule is how this would
// break again. The setting used to be saved and never read.

const mockPush = jest.fn(async () => {});
jest.mock("@/lib/notifications/push", () => ({ sendPushNotificationToProfile: (...args: unknown[]) => mockPush(...(args as [])) }));

const mockFlags = { guidance: true };
jest.mock("@/lib/billing/feature-flags", () =>
  Object.defineProperty({ ...jest.requireActual("@/lib/billing/feature-flags") }, "GUIDANCE_ENABLED", {
    get: () => mockFlags.guidance,
    enumerable: true,
  })
);

import { pauseSharingHint, sharingPausedNotice } from "@nutriai/dashboard-core";
import { isSharingPaused, setSharingPaused } from "@nutriai/end-user-core";
import {
  fetchSharingPauses,
  getClientDetails,
  getClients,
  getContactDetails,
  getContacts,
  getRemovedClients,
  isHiddenByPause,
  withoutPausedMeals,
} from "@nutriai/nutrition-core";

import type { FoodAnalysisResult } from "@/lib/ai/food-analyzer";
import { updateDietaryProfileForSavedMeal } from "@/lib/dietary-profile/sync";
import { confirmPlannedMeal } from "@/lib/guidance/day-plan";
import { planMealRequest } from "@/lib/guidance/requests";
import { loadGuidanceDashboard, loadGuidanceView } from "@/lib/guidance/view";
import { notifyCaregiverOfFamilyMeal } from "@/lib/notifications/family-meal";

import { reactToMeal } from "../../apps/mobile-api/src/lib/meal-reactions";
import { makeGuidanceDb, type GuidanceRows, type Row } from "./helpers/guidance-db";

const OWNER = "profile-manan";
const HOUR = 60 * 60 * 1000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();

/** PostgREST for the loaders: real eq/in/is/gte filters and ordering, a
 * signed-in user, and a photo bucket. `fail` makes reading a table error. */
function fakeDb(tables: Record<string, Row[]>, opts: { fail?: string[] } = {}): any {
  const signed: string[] = [];
  const inserted: Record<string, Row[]> = {};
  const from = (table: string) => {
    let rows = [...(tables[table] ?? [])];
    const error = opts.fail?.includes(table) ? { message: `${table} is unavailable` } : null;
    const result = () => (error ? { data: null, error } : { data: rows, error: null });
    const b: any = {
      eq: (c: string, v: unknown) => ((rows = rows.filter((r) => r[c] === v)), b),
      in: (c: string, v: unknown[]) => ((rows = rows.filter((r) => v.includes(r[c]))), b),
      gte: (c: string, v: string) => ((rows = rows.filter((r) => Date.parse(String(r[c])) >= Date.parse(v))), b),
      is: (c: string, v: unknown) => ((rows = rows.filter((r) => (r[c] ?? null) === v)), b),
      not: (c: string, _op: string, v: unknown) => ((rows = rows.filter((r) => (r[c] ?? null) !== v)), b),
      order: (c: string, o?: { ascending?: boolean }) => {
        rows.sort((x, y) => String(x[c]).localeCompare(String(y[c])) * (o?.ascending === false ? -1 : 1));
        return b;
      },
      single: async () => ({ data: error ? null : rows[0] ?? null, error: error ?? (rows[0] ? null : { message: "no rows" }) }),
      maybeSingle: async () => ({ data: error ? null : rows[0] ?? null, error }),
      then: (resolve: (v: unknown) => unknown) => resolve(result()),
    };
    for (const m of ["select", "limit", "lte", "lt", "gt", "neq"]) b[m] = () => b;
    b.insert = async (row: Row) => ((inserted[table] ??= []).push(row), { data: null, error: null });
    b.update = () => b;
    return b;
  };
  return {
    from,
    signed,
    inserted,
    auth: { getUser: async () => ({ data: { user: { id: OWNER } } }) },
    storage: {
      from: () => ({
        createSignedUrl: async (path: string) => (signed.push(path), { data: { signedUrl: `https://signed.test/${path}` }, error: null }),
      }),
    },
  };
}

const nutrients = (kcal: number) => ({
  total_calories_min: kcal,
  total_calories_max: kcal,
  total_protein_min: 20,
  total_protein_max: 20,
  total_carbs_min: 50,
  total_carbs_max: 50,
  total_fat_min: 10,
  total_fat_max: 10,
  total_fiber_min: 5,
  total_fiber_max: 5,
});

/** One meal from before the pause, one logged at the very moment of it, and
 * one since. */
const PAUSED_AT = ago(5);
function mealsFor(column: "adults_contact_id" | "client_id", id: string): Row[] {
  return [
    { id: "before", [column]: id, meal_type: "breakfast", logged_at: ago(8), image_url: "before.jpg", foods: [], ...nutrients(400) },
    { id: "at", [column]: id, meal_type: "snack", logged_at: PAUSED_AT, image_url: "at.jpg", foods: [], ...nutrients(200) },
    { id: "since", [column]: id, meal_type: "lunch", logged_at: ago(1), image_url: "since.jpg", foods: [], ...nutrients(900) },
  ];
}
const paused = (contact_id: string, paused_at: string | null = PAUSED_AT): Row => ({ contact_id, contact_type: "adults", paused_at });

describe("the rule", () => {
  it("hides a meal from the moment of the pause on, whatever way the time is written", () => {
    expect(isHiddenByPause("2027-01-01T10:00:00Z", "2027-01-01T10:00:00+00:00")).toBe(true);
    expect(isHiddenByPause("2027-01-01 15:29:59+05:30", "2027-01-01T10:00:00.000Z")).toBe(false);
    expect(isHiddenByPause("2027-01-01 15:30:01+05:30", "2027-01-01T10:00:00.000Z")).toBe(true);
    expect(isHiddenByPause("2027-01-01T10:00:00Z", null)).toBe(false);
  });

  it("hides a meal whose time can't be read, rather than guessing it's old", () => {
    expect(isHiddenByPause("not a date", PAUSED_AT)).toBe(true);
  });

  it("leaves every meal alone when sharing isn't paused", () => {
    const rows = [{ logged_at: ago(1) }];
    expect(withoutPausedMeals(rows, undefined)).toBe(rows);
  });

  it("never applies to someone tracking themselves", async () => {
    const db = fakeDb({ end_user_access_settings: [paused("me"), paused("mum")] });
    expect(
      await fetchSharingPauses(db, [
        { id: "me", relationship_type: "self" },
        { id: "mum", relationship_type: null },
      ])
    ).toEqual({ mum: PAUSED_AT });
  });

  it("fails rather than reading an unreadable setting as not paused", async () => {
    const db = fakeDb({}, { fail: ["end_user_access_settings"] });
    await expect(fetchSharingPauses(db, [{ id: "mum" }])).rejects.toThrow("sharing is paused");
  });
});

describe.each(["family", "coach"] as const)("what a %s account sees", (kind) => {
  const ID = `${kind}-person`;
  const WORKSPACE = "w1";
  const person: Row =
    kind === "family"
      ? { id: ID, workspace_id: WORKSPACE, caregiver_id: OWNER, full_name: "Kamlesh Mehta", relationship_type: "family_caregiver", goals: [] }
      : { id: ID, workspace_id: WORKSPACE, trainer_id: OWNER, full_name: "Ravi Kumar", goals: [] };

  function world(pausedAt: string | null, over: Row = {}) {
    const db = fakeDb({
      adults_contacts: kind === "family" ? [{ ...person, ...over }] : [],
      gym_clients: kind === "coach" ? [{ ...person, ...over }] : [],
      meal_logs: mealsFor(kind === "family" ? "adults_contact_id" : "client_id", ID),
      end_user_access_settings: [paused(ID, pausedAt)],
    });
    return {
      db,
      list: async () => (kind === "family" ? (await getContacts(WORKSPACE, db, db))[0] : (await getClients(WORKSPACE, db, db))[0]),
      details: async () => {
        const d = kind === "family" ? await getContactDetails(ID, db, db, 30) : await getClientDetails(ID, db, db, 30);
        return { person: (d as any).contact ?? (d as any).client, meals: d!.meals };
      },
    };
  }

  it("is only the meals from before the pause, in the person's page", async () => {
    const { db, details } = world(PAUSED_AT);
    const d = await details();
    expect(d.meals.map((m) => m.id)).toEqual(["before"]);
    expect(d.person).toMatchObject({ mealCount: 1, sharingPausedAt: PAUSED_AT });
    // Not even a link to a hidden photo is made.
    expect(db.signed.filter((p: string) => p !== "before.jpg")).toEqual([]);
  });

  it("leaves hidden meals out of the list's counts, totals, last meal and photo", async () => {
    const { db, list } = world(PAUSED_AT);
    const p = (await list()) as any;
    expect(p.sharingPausedAt).toBe(PAUSED_AT);
    expect(p.mealCount).toBe(1);
    expect(Date.parse(p.lastMealAt)).toBeLessThan(Date.parse(PAUSED_AT));
    expect(p.macroSummary.week.calories + p.macroSummary.today.calories).toBeLessThanOrEqual(800);
    expect(p.last7DaysMealCount).toBe(1);
    expect(db.signed).not.toContain("since.jpg");
  });

  it("is everything again once they resume, including what was logged in between", async () => {
    const { details, list } = world(null);
    const d = await details();
    expect(d.meals.map((m) => m.id)).toEqual(["since", "at", "before"]);
    expect(d.person.sharingPausedAt).toBeUndefined();
    expect((await list()).mealCount).toBe(3);
  });

  it("is an error, not the meals, when the pause can't be checked", async () => {
    const db = fakeDb(
      {
        adults_contacts: kind === "family" ? [person] : [],
        gym_clients: kind === "coach" ? [person] : [],
        meal_logs: mealsFor(kind === "family" ? "adults_contact_id" : "client_id", ID),
      },
      { fail: ["end_user_access_settings"] }
    );
    const load = kind === "family" ? getContactDetails(ID, db, db, 30) : getClientDetails(ID, db, db, 30);
    await expect(load).rejects.toThrow("sharing is paused");
  });

  it("stays hidden after the person is removed", async () => {
    if (kind !== "coach") return;
    const { db } = world(PAUSED_AT, { deleted_at: ago(0.5) });
    expect((await getRemovedClients(WORKSPACE, db, db))[0].mealCount).toBe(1);
  });
});

describe("the meal notification", () => {
  const contact = { id: "mum", full_name: "Kamlesh Mehta", caregiver_id: OWNER, relationship: null, relationship_type: "family_caregiver", gender: null };
  const workspace = { id: "w1", plan: "family", product: "adults", type: "family" };
  const send = (settings: Row[], fail: string[] = []) =>
    notifyCaregiverOfFamilyMeal(fakeDb({ end_user_access_settings: settings, workspaces: [workspace], entitlements: [{ workspace_id: "w1", plan: "family" }] }, { fail }), {
      workspaceId: "w1",
      mealType: "lunch",
      contact,
    });

  beforeEach(() => mockPush.mockClear());

  it("isn't sent while sharing is paused, or when that can't be checked", async () => {
    await send([paused("mum")]);
    await send([], ["end_user_access_settings"]);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("is sent otherwise", async () => {
    await send([]);
    await send([paused("mum", null)]);
    expect(mockPush).toHaveBeenCalledTimes(2);
  });
});

describe("food preferences learned from meals", () => {
  const learn = async (pausedAt: string | null) => {
    const saved: Row[] = [];
    const db = fakeDb({
      adults_contacts: [{ id: "mum", relationship_type: "family_caregiver", dietary_profile: null }],
      meal_logs: [{ adults_contact_id: "mum", foods: [{ name: "Pork curry" }], logged_at: ago(200) }],
      end_user_access_settings: [paused("mum", pausedAt)],
    });
    const from = db.from;
    db.from = (table: string) => ({ ...from(table), update: (row: Row) => (saved.push(row), { eq: async () => ({ error: null }) }) });
    await updateDietaryProfileForSavedMeal(db, true, "mum", { foods: [{ name: "Pork curry" }], confidence: "high" } as FoodAnalysisResult);
    return saved;
  };

  it("aren't updated while sharing is paused, since the caregiver sees them", async () => {
    expect(await learn(PAUSED_AT)).toEqual([]);
    expect(await learn(null)).toHaveLength(1);
  });
});

describe("reacting to a meal", () => {
  const react = (mealLogId: string, pausedAt: string | null) => {
    const db = fakeDb({
      adults_contacts: [{ id: "mum", caregiver_id: OWNER, whatsapp_number: "+910000000000", relationship_type: "family_caregiver" }],
      meal_logs: mealsFor("adults_contact_id", "mum"),
      end_user_access_settings: [paused("mum", pausedAt)],
    });
    return { db, result: reactToMeal({ supabase: db, admin: db, reactorProfileId: OWNER, contactId: "mum", mealLogId, emoji: "👍" }) };
  };
  beforeEach(() => jest.spyOn(console, "error").mockImplementation(() => {}));
  afterEach(() => jest.restoreAllMocks());

  it("answers as if a hidden meal isn't there, and works on the others", async () => {
    const hidden = react("since", PAUSED_AT);
    expect(await hidden.result).toEqual({ error: "Meal not found" });
    expect(hidden.db.inserted.meal_reactions).toBeUndefined();
    expect(await react("before", PAUSED_AT).result).toEqual({ emoji: "👍" });
    expect(await react("since", null).result).toEqual({ emoji: "👍" });
  });
});

describe("Guidance mode", () => {
  const TZ = "Asia/Kolkata";
  const KAMLESH = "contact-kamlesh";
  const RAVI = "client-ravi";
  // 14:00 IST on the 4th. Paused at 11:30 IST on the 3rd.
  const now = new Date("2026-11-04T08:30:00Z");
  const PAUSED = "2026-11-03T06:00:00+00:00";

  function rows(pausedAt: string | null, relationship = "family_caregiver"): GuidanceRows {
    const meals = (column: string, id: string, prefix: string): Row[] => [
      { id: `${prefix}1`, [column]: id, logged_at: "2026-11-02T03:00:00Z", meal_type: "breakfast", foods: [], ...nutrients(400) },
      { id: `${prefix}2`, [column]: id, logged_at: "2026-11-03T03:00:00Z", meal_type: "breakfast", foods: [], ...nutrients(410) },
      { id: `${prefix}3`, [column]: id, logged_at: "2026-11-03T08:00:00Z", meal_type: "lunch", foods: [], ...nutrients(700) },
      { id: `${prefix}4`, [column]: id, logged_at: "2026-11-04T03:00:00Z", meal_type: "breakfast", foods: [], ...nutrients(420) },
    ];
    const target = { effective_from: "2026-11-01", effective_to: null, policy_version: "v1-mifflin-2026-10", calories_kcal: 1890, protein_g: 95, carbs_g: 230, fat_g: 63, fiber_g: 30, explanation: "x" };
    return {
      adults_contacts: [{ id: KAMLESH, caregiver_id: OWNER, relationship_type: relationship, timezone: TZ, full_name: "Kamlesh Mehta", age: 64 }],
      gym_clients: [{ id: RAVI, trainer_id: OWNER, timezone: TZ, full_name: "Ravi Kumar", age: 30 }],
      nutrition_policy_versions: [{ version: "v1-mifflin-2026-10", status: "unreviewed" }],
      nutrition_guidance: [
        { id: "g1", adults_contact_id: KAMLESH, mode: "guidance", activated_at: "2026-11-01T04:00:00Z", activated_via: "caregiver" },
        { id: "g2", gym_client_id: RAVI, mode: "guidance", activated_at: "2026-11-01T04:00:00Z", activated_via: "coach" },
      ],
      nutrition_guidance_screening: [],
      nutrition_targets: [
        { id: "t1", adults_contact_id: KAMLESH, ...target },
        { id: "t2", gym_client_id: RAVI, ...target },
      ],
      meal_logs: [...meals("adults_contact_id", KAMLESH, "k"), ...meals("client_id", RAVI, "r")],
      nutrition_meal_skips: [
        { id: "s1", adults_contact_id: KAMLESH, local_date: "2026-11-02", meal_slot: "dinner", confirmed_via: "caregiver" },
        { id: "s2", adults_contact_id: KAMLESH, local_date: "2026-11-04", meal_slot: "lunch", confirmed_via: "end_user_session" },
      ],
      end_user_access_settings: [paused(KAMLESH, pausedAt), paused(RAVI, pausedAt)],
    };
  }

  const owner = { kind: "caregiver" as const, profileId: OWNER };
  const self = { kind: "end_user_session" as const, contactId: KAMLESH };

  it.each([
    ["a family member", KAMLESH, "adults" as const, "k"],
    ["a coach", RAVI, "gym" as const, "r"],
  ])("shows %s nothing from after the pause", async (_who, contactId, contactType, prefix) => {
    const d = await loadGuidanceDashboard(makeGuidanceDb(rows(PAUSED)), { contactId, contactType, now, photos: false });
    expect(d).toMatchObject({ sharingPausedAt: PAUSED, today: null, nextSteps: null });
    expect(d!.meals.map((m) => m.id)).toEqual(expect.arrayContaining([`${prefix}1`, `${prefix}2`]));
    expect(d!.meals).toHaveLength(2);
    // The 3rd keeps the breakfast from before the pause; the 4th isn't
    // listed as a day nothing was logged.
    expect(d!.history.map((x) => x.date)).toEqual(["2026-11-03", "2026-11-02", "2026-11-01"]);
    expect(d!.history[0].totals.calories.consumed).toBe(410);
    expect(d!.skips.map((s) => s.date)).not.toContain("2026-11-04");
  });

  it("drops the day of the pause when nothing was logged before it", async () => {
    const d = await loadGuidanceDashboard(makeGuidanceDb(rows("2026-11-03T02:00:00Z")), { contactId: KAMLESH, now, photos: false });
    expect(d!.history.map((x) => x.date)).toEqual(["2026-11-02", "2026-11-01"]);
  });

  it("changes nothing in the person's own view, or for someone tracking themselves", async () => {
    const own = await loadGuidanceDashboard(makeGuidanceDb(rows(PAUSED)), { contactId: KAMLESH, now, photos: false, ownView: true });
    const myself = await loadGuidanceDashboard(makeGuidanceDb(rows(PAUSED, "self")), { contactId: KAMLESH, now, photos: false });
    for (const d of [own, myself]) {
      expect(d!.sharingPausedAt).toBeNull();
      expect(d!.meals).toHaveLength(4);
      expect(d!.today!.totals.calories.consumed).toBe(420);
    }
  });

  it("shows everything again on resuming", async () => {
    const d = await loadGuidanceDashboard(makeGuidanceDb(rows(null)), { contactId: KAMLESH, now, photos: false });
    expect(d).toMatchObject({ sharingPausedAt: null });
    expect(d!.meals).toHaveLength(4);
    expect(d!.history).toHaveLength(4);
  });

  it("keeps today's totals off the settings screen, except the person's own", async () => {
    const db = () => makeGuidanceDb(rows(PAUSED));
    const theirs = await loadGuidanceView(db(), { contactId: KAMLESH, actor: owner, now });
    const own = await loadGuidanceView(db(), { contactId: KAMLESH, actor: self, now });
    expect(theirs).toMatchObject({ kind: "active", today: null });
    expect(own).toMatchObject({ kind: "active", today: { totals: { mealCount: 1 } } });
  });

  it("doesn't let an account holder plan from, or log, meals they can't see", async () => {
    const data = rows(PAUSED);
    data.nutrition_meal_plans = [
      { id: "p1", adults_contact_id: KAMLESH, local_date: "2026-11-04", meal_slot: "lunch", status: "planned", planned_via: "caregiver", suggestion: {}, created_at: "2026-11-04T01:00:00Z" },
    ];
    const db = makeGuidanceDb(data);
    expect(await planMealRequest(db, { actor: owner, contactType: "adults" }, KAMLESH, "any-option")).toMatchObject({ ok: false, kind: "invalid" });
    expect(await confirmPlannedMeal(db, { contactId: KAMLESH, actor: owner, planId: "p1", now })).toMatchObject({
      ok: false,
      message: expect.stringContaining("Sharing is paused"),
    });
    expect(data.meal_logs).toHaveLength(8);
  });
});

describe("the switch itself", () => {
  function settingsDb(existing: Row | null, fail = false) {
    const writes: Row[] = [];
    let row = existing;
    return {
      writes,
      db: {
        from: () => ({
          select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }),
          upsert: async (r: Row) => {
            if (fail) return { error: { message: "connection lost" } };
            writes.push(r);
            row = { ...row, ...r };
            return { error: null };
          },
        }),
      } as any,
    };
  }

  it("keeps the first time when pausing twice, so nothing logged in between is revealed", async () => {
    const { db, writes } = settingsDb(paused("mum"));
    await setSharingPaused(db, "mum", "adults", true);
    expect(writes).toEqual([]);
    await setSharingPaused(db, "mum", "adults", false);
    expect(await isSharingPaused(db, "mum")).toBe(false);
  });

  it("says so when it couldn't be saved", async () => {
    const { db } = settingsDb(null, true);
    await expect(setSharingPaused(db, "mum", "adults", true)).rejects.toThrow("connection lost");
  });
});

describe("the wording", () => {
  it("dates the pause in the person's own timezone, and leaves the date out when that isn't known", () => {
    expect(sharingPausedNotice("Kamlesh", "2027-01-02T20:00:00Z", "Asia/Kolkata")).toBe(
      "Kamlesh paused sharing on 3 January. Meals logged since then are hidden until they resume."
    );
    expect(sharingPausedNotice("Ravi", "2027-01-02T20:00:00Z")).toBe(
      "Ravi paused sharing. Meals logged since then are hidden until they resume."
    );
  });

  it("tells the person that resuming shares the meals in between", () => {
    expect(pauseSharingHint(true)).toContain("they're shared too");
    expect(pauseSharingHint(false)).toContain("are shared then");
  });
});
