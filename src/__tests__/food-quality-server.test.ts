import { applyCoachFoodQualityDefault } from "@nutriai/nutrition-core";

import { backfillFoodQuality } from "@/lib/food-quality/backfill";
import { setCoachDefault, setGoal, setGoalForClients } from "@/lib/food-quality/goals";
import { loadFoodQualityOverview } from "@/lib/food-quality/overview";
import { classifySavedMeal } from "@/lib/food-quality/record";
import { answerQuestion, correctFood, forgetFood, markReviewed } from "@/lib/food-quality/review";
import { loadFoodQualityRange, loadFoodQualityView } from "@/lib/food-quality/view";
import type { GuidanceActor } from "@/lib/guidance/authorization";

import { makeGuidanceDb, type FailingWrites, type GuidanceRows, type Row } from "./helpers/guidance-db";

// The server side of Food Quality: who may do what, how targets and their
// history are kept, and what happens to a meal's classification from being
// saved to being corrected. All against an in-memory database that enforces
// migration 0072's constraints.

const NOW = new Date("2026-12-15T12:00:00Z"); // 17:30 in Kolkata
const COACH: GuidanceActor = { kind: "caregiver", profileId: "coach-1" };
const OTHER_COACH: GuidanceActor = { kind: "caregiver", profileId: "coach-2" };
const CLIENT: GuidanceActor = { kind: "end_user_session", contactId: "client-1" };

let rows: GuidanceRows;
let failing: FailingWrites;
let db: ReturnType<typeof makeGuidanceDb>;

beforeEach(() => {
  process.env.FOOD_QUALITY_ENABLED = "true";
  failing = [];
  rows = {
    adults_contacts: [
      { id: "me", caregiver_id: "user-1", full_name: "Sam Rao", relationship_type: "self", timezone: "Asia/Kolkata", deleted_at: null },
      { id: "mum", caregiver_id: "user-1", full_name: "Kamla Rao", relationship_type: "family_caregiver", timezone: "Asia/Kolkata", deleted_at: null },
    ],
    gym_clients: [
      { id: "client-1", trainer_id: "coach-1", full_name: "Asha Iyer", timezone: "Asia/Kolkata", deleted_at: null, custom_macro_targets: { calories: { target: 2000 } } },
      { id: "client-2", trainer_id: "coach-1", full_name: "Ben Tan", timezone: "Asia/Kolkata", deleted_at: null },
      { id: "client-3", trainer_id: "coach-2", full_name: "Chitra Nair", timezone: "Asia/Kolkata", deleted_at: null },
    ],
    nutrition_policy_versions: [],
    nutrition_guidance: [],
    nutrition_guidance_screening: [],
    nutrition_targets: [],
    meal_logs: [],
    profiles: [
      { id: "coach-1", full_name: "Ravi Menon", email: "ravi@example.com" },
      { id: "coach-2", full_name: "Lee Wong", email: "lee@example.com" },
      { id: "user-1", full_name: "Sam Rao", email: "sam@example.com" },
    ],
  };
  db = makeGuidanceDb(rows, failing);
});
afterEach(() => {
  delete process.env.FOOD_QUALITY_ENABLED;
});

const coached = { contactId: "client-1", contactType: "gym" as const, now: NOW };
const own = { contactId: "me", contactType: "adults" as const, now: NOW, actor: { kind: "caregiver", profileId: "user-1" } as GuidanceActor };
const goals = () => rows.food_quality_goals ?? [];
const openGoal = (column: string, id: string) => goals().find((g) => g[column] === id && (g.effective_to ?? null) === null);

const food = (name: string, kcal: number, label?: Row): Row => ({ name, calories_min: kcal, calories_max: kcal, protein_min: 5, protein_max: 5, ...(label ? { food_quality: label } : {}) });
const DONUT_LABEL = { nova_group: 4, category: "DISCRETIONARY", discretionary_type: "desserts_sweets", preparation: "packaged", basis: "visible", confidence: "HIGH" };
let mealCount = 0;
function addMeal(id: string, daysAgo: number, foods: Row[], who: Row = { client_id: "client-1" }): Row {
  const kcal = foods.reduce((s, f) => s + Number(f.calories_min), 0);
  const meal: Row = {
    id,
    // Lunchtime in Kolkata, a minute apart.
    logged_at: new Date(Date.parse("2026-12-15T07:00:00.000Z") - daysAgo * 86_400_000 + mealCount++ * 60_000).toISOString(),
    meal_type: "lunch",
    ai_summary: null,
    image_url: null,
    foods,
    total_calories_min: kcal,
    total_calories_max: kcal,
    ...who,
  };
  rows.meal_logs.push(meal);
  return meal;
}
const classify = (meal: Row, message?: string, trigger: "ingestion" | "correction" = "ingestion") =>
  classifySavedMeal(db, { mealId: String(meal.id), isAdults: false, entityId: "client-1", analysis: meal as never, message, trigger });
const analysisOf = (id: string) => (rows.food_quality_analyses ?? []).find((a) => a.meal_log_id === id);
async function view(actor: GuidanceActor = COACH) {
  const r = await loadFoodQualityView(db, { ...coached, actor });
  if (!r.ok) throw new Error(r.kind);
  return r.view;
}

describe("setting a target", () => {
  it("lets someone tracking themselves switch on, change and switch off, keeping the history", async () => {
    expect(await setGoal(db, { ...own, change: { enabled: true } })).toMatchObject({ ok: true, goal: { targetPercentage: 10, enabled: true } });
    const later = new Date("2026-12-18T12:00:00Z");
    expect(await setGoal(db, { ...own, now: later, change: { targetPercentage: 15 } })).toMatchObject({ ok: true, changed: true });
    expect(await setGoal(db, { ...own, now: new Date("2026-12-20T12:00:00Z"), change: { enabled: false } })).toMatchObject({ ok: true, goal: { targetPercentage: 15, enabled: false } });
    expect(goals().map((g) => [g.target_percentage, g.enabled, g.effective_from, g.effective_to ?? null, g.set_by])).toEqual([
      [10, true, "2026-12-15", "2026-12-18", "self"],
      [15, true, "2026-12-18", "2026-12-20", "self"],
      [15, false, "2026-12-20", null, "self"],
    ]);
  });

  it("refuses 0, 101 and nonsense, and changes nothing", async () => {
    for (const targetPercentage of [0, 101, -5, "abc", null]) {
      expect(await setGoal(db, { ...own, change: { targetPercentage } })).toMatchObject({ ok: false, kind: "invalid" });
    }
    expect(goals()).toHaveLength(0);
  });

  it("writes nothing when nothing changed", async () => {
    await setGoal(db, { ...own, change: { targetPercentage: 12 } });
    expect(await setGoal(db, { ...own, change: { targetPercentage: 12, enabled: true } })).toMatchObject({ ok: true, changed: false });
    expect(goals()).toHaveLength(1);
  });

  it("keeps the old target in force when the new one can't be saved", async () => {
    await setGoal(db, { ...own, change: { targetPercentage: 12 } });
    failing.push("food_quality_goals.insert");
    expect(await setGoal(db, { ...own, change: { targetPercentage: 20 } })).toMatchObject({ ok: false, kind: "write_failed" });
    expect(openGoal("adults_contact_id", "me")).toMatchObject({ target_percentage: 12 });
  });

  it("gives a coach individual targets, locked until they say otherwise", async () => {
    await setGoal(db, { ...coached, actor: COACH, change: { targetPercentage: 8 } });
    await setGoal(db, { ...coached, contactId: "client-2", actor: COACH, change: { targetPercentage: 20 } });
    expect(openGoal("gym_client_id", "client-1")).toMatchObject({ target_percentage: 8, client_can_edit: false, set_by: "coach", set_by_profile_id: "coach-1" });
    expect(openGoal("gym_client_id", "client-2")).toMatchObject({ target_percentage: 20 });
  });

  it("holds a client to a locked target, on the app and WhatsApp alike", async () => {
    await setGoal(db, { ...coached, actor: COACH, change: { targetPercentage: 8 } });
    for (const actor of [CLIENT, { kind: "whatsapp", contactId: "client-1" } as GuidanceActor]) {
      expect(await setGoal(db, { ...coached, actor, change: { targetPercentage: 30 } })).toMatchObject({ ok: false, kind: "forbidden" });
      expect(await setGoal(db, { ...coached, actor, change: { enabled: false } })).toMatchObject({ ok: false, kind: "forbidden" });
      // Nor can they unlock it first.
      expect(await setGoal(db, { ...coached, actor, change: { clientCanEdit: true } })).toMatchObject({ ok: false, kind: "forbidden" });
      expect(await setGoal(db, { ...coached, actor, change: { targetPercentage: 30, clientCanEdit: true } })).toMatchObject({ ok: false, kind: "forbidden" });
    }
    expect(goals()).toHaveLength(1);
  });

  it("lets a client change an unlocked one, and only the percentage", async () => {
    await setGoal(db, { ...coached, actor: COACH, change: { targetPercentage: 8, clientCanEdit: true } });
    expect(await setGoal(db, { ...coached, actor: CLIENT, change: { targetPercentage: 12 } })).toMatchObject({ ok: true });
    expect(openGoal("gym_client_id", "client-1")).toMatchObject({ target_percentage: 12, set_by: "person", client_can_edit: true });
    expect(await setGoal(db, { ...coached, actor: CLIENT, change: { enabled: false } })).toMatchObject({ ok: false, kind: "forbidden" });
  });

  it("doesn't let a client switch it on for themselves", async () => {
    expect(await setGoal(db, { ...coached, actor: CLIENT, change: { targetPercentage: 12 } })).toMatchObject({ ok: false, kind: "forbidden" });
    expect(goals()).toHaveLength(0);
  });

  it("keeps coaches out of each other's clients, whatever they ask", async () => {
    await setGoal(db, { ...coached, actor: COACH, change: { targetPercentage: 8 } });
    addMeal("m1", 0, [food("Donut", 300, DONUT_LABEL)]);
    await classify(rows.meal_logs[0]);
    const who = { ...coached, actor: OTHER_COACH };
    const key = (analysisOf("m1")!.components as Row[])[0].key;
    expect(await setGoal(db, { ...who, change: { targetPercentage: 50 } })).toMatchObject({ ok: false, kind: "not_found" });
    expect(await loadFoodQualityView(db, who)).toMatchObject({ ok: false, kind: "not_found" });
    expect(await loadFoodQualityRange(db, { ...who, from: "2026-12-01", to: "2026-12-10" })).toMatchObject({ ok: false, kind: "not_found" });
    expect(await correctFood(db, { ...who, input: { mealId: "m1", componentKey: key, category: "WHOLE_FOOD" } })).toMatchObject({ ok: false, kind: "not_found" });
    expect(await markReviewed(db, { ...who, mealId: "m1" })).toMatchObject({ ok: false, kind: "not_found" });
    expect(await setGoalForClients(db, { coachProfileId: "coach-2", clientIds: ["client-1"], change: { targetPercentage: 50 }, now: NOW })).toMatchObject({ ok: true, updated: 0, failed: 1 });
    expect(openGoal("gym_client_id", "client-1")).toMatchObject({ target_percentage: 8 });
  });

  it("lets a family caregiver and the person they track both change it", async () => {
    const mum = { contactId: "mum", contactType: "adults" as const, now: NOW };
    expect(await setGoal(db, { ...mum, actor: { kind: "caregiver", profileId: "user-1" }, change: { targetPercentage: 10 } })).toMatchObject({ ok: true });
    expect(await setGoal(db, { ...mum, actor: { kind: "end_user_session", contactId: "mum" }, change: { targetPercentage: 15 } })).toMatchObject({ ok: true });
    expect(goals().map((g) => g.set_by)).toEqual(["caregiver", "person"]);
  });
});

describe("who has it", () => {
  it("is nobody while the flag is unset, and no table is touched", async () => {
    delete process.env.FOOD_QUALITY_ENABLED;
    rows.food_quality_goals = [{ id: "g", gym_client_id: "client-1", target_percentage: 10, enabled: true, client_can_edit: false, set_by: "coach", effective_from: "2026-12-01" }];
    failing.push("food_quality_goals.select", "food_quality_analyses.select");
    expect(await loadFoodQualityView(db, { ...coached, actor: COACH })).toMatchObject({ ok: false, kind: "unavailable" });
    expect(await setGoal(db, { ...coached, actor: COACH, change: { targetPercentage: 20 } })).toMatchObject({ ok: false, kind: "unavailable" });
    expect(await classify(addMeal("m1", 0, [food("Donut", 300)]))).toBeNull();
    expect(rows.food_quality_analyses ?? []).toHaveLength(0);
  });

  it("is the billing whitelist's people in beta", async () => {
    process.env.FOOD_QUALITY_ENABLED = "beta";
    expect(await loadFoodQualityView(db, { ...coached, actor: COACH })).toMatchObject({ ok: false, kind: "unavailable" });
    const before = process.env.BILLING_TEST_WHITELIST_EMAILS;
    process.env.BILLING_TEST_WHITELIST_EMAILS = "ravi@example.com";
    expect(await loadFoodQualityView(db, { ...coached, actor: COACH })).toMatchObject({ ok: true });
    if (before === undefined) delete process.env.BILLING_TEST_WHITELIST_EMAILS;
    else process.env.BILLING_TEST_WHITELIST_EMAILS = before;
  });
});

describe("a coach's default and several clients at once", () => {
  it("applies to new clients only, and never to a target already set", async () => {
    await setGoal(db, { ...coached, actor: COACH, change: { targetPercentage: 8 } });
    expect(await setCoachDefault(db, { coachProfileId: "coach-1", targetPercentage: 15, enabled: true, clientCanEdit: true })).toEqual({ ok: true });
    expect(openGoal("gym_client_id", "client-1")).toMatchObject({ target_percentage: 8 });
    expect(await applyCoachFoodQualityDefault(() => db, { clientId: "client-1", coachProfileId: "coach-1", now: NOW })).toBe(false);
    expect(await applyCoachFoodQualityDefault(() => db, { clientId: "client-2", coachProfileId: "coach-1", now: NOW })).toBe(true);
    expect(openGoal("gym_client_id", "client-1")).toMatchObject({ target_percentage: 8 });
    expect(openGoal("gym_client_id", "client-2")).toMatchObject({ target_percentage: 15, client_can_edit: true, origin: "coach_default" });
  });

  it("does nothing for a coach without a default, or with it switched off", async () => {
    expect(await applyCoachFoodQualityDefault(() => db, { clientId: "client-2", coachProfileId: "coach-1", now: NOW })).toBe(false);
    await setCoachDefault(db, { coachProfileId: "coach-1", targetPercentage: 15, enabled: false, clientCanEdit: false });
    expect(await applyCoachFoodQualityDefault(() => db, { clientId: "client-2", coachProfileId: "coach-1", now: NOW })).toBe(false);
    expect(goals()).toHaveLength(0);
  });

  it("sets the chosen clients and keeps what each had before", async () => {
    await setGoal(db, { ...coached, actor: COACH, change: { targetPercentage: 8 } });
    const result = await setGoalForClients(db, { coachProfileId: "coach-1", clientIds: ["client-1", "client-2", "client-3"], change: { targetPercentage: 15 }, now: NOW });
    expect(result).toEqual({ ok: true, updated: 2, unchanged: 0, failed: 1 });
    expect(goals().filter((g) => g.gym_client_id === "client-1").map((g) => g.target_percentage)).toEqual([8, 15]);
    expect(openGoal("gym_client_id", "client-3")).toBeUndefined();
    expect(await setGoalForClients(db, { coachProfileId: "coach-1", clientIds: [], change: { targetPercentage: 15 } })).toMatchObject({ ok: false, kind: "invalid" });
  });
});

describe("a meal's classification", () => {
  beforeEach(async () => {
    await setGoal(db, { ...coached, actor: COACH, change: { targetPercentage: 10 } });
  });

  it("is saved with the meal, and once however often the message is delivered", async () => {
    const meal = addMeal("m1", 0, [food("Donut", 300, DONUT_LABEL), food("Boiled egg", 80)]);
    await Promise.all([classify(meal), classify(meal)]);
    await classify(meal);
    expect(rows.food_quality_analyses).toHaveLength(1);
    expect(analysisOf("m1")).toMatchObject({ total_kcal: 380, discretionary_kcal: 300, framework_version: "1.0", trigger: "ingestion" });
    expect((await view()).data!.sevenDays).toMatchObject({ discretionaryKcal: 300, totalKcal: 380 });
  });

  it("isn't made for someone who hasn't switched it on", async () => {
    const meal = addMeal("m1", 0, [food("Donut", 300)], { client_id: "client-2" });
    expect(await classifySavedMeal(db, { mealId: "m1", isAdults: false, entityId: "client-2", analysis: meal as never, trigger: "ingestion" })).toBeNull();
    expect(rows.food_quality_analyses ?? []).toHaveLength(0);
  });

  it("failing leaves the meal alone and shows it as pending, never as nothing", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    failing.push("food_quality_analyses.insert", "food_quality_analyses.upsert");
    const meal = addMeal("m1", 0, [food("Donut", 300)]);
    expect(await classify(meal)).toBeNull();
    const data = (await view()).data!;
    expect(data.sevenDays).toMatchObject({ totalKcal: 300, unknownKcal: 300, status: "insufficient_data" });
    expect(data.toReview).toEqual(["m1"]);
    expect(data.meals.m1).toMatchObject({ pending: true, classification: "UNKNOWN" });
    // And it's picked up the next time anyone looks.
    failing.length = 0;
    expect((await view()).data!.sevenDays).toMatchObject({ discretionaryKcal: 300, unknownKcal: 0 });
  });

  it("follows an edit to the meal", async () => {
    const meal = addMeal("m1", 0, [food("Donut", 300, DONUT_LABEL)]);
    await classify(meal);
    Object.assign(meal, { foods: [food("Apple", 90)], total_calories_min: 90, total_calories_max: 90 });
    await classify(meal, undefined, "correction");
    expect(analysisOf("m1")).toMatchObject({ total_kcal: 90, discretionary_kcal: 0, trigger: "correction" });
    // The first result is still there.
    expect(analysisOf("m1")!.original).toMatchObject({ quality: { discretionaryCalories: 300 } });
  });

  it("keeps the words about how it was made, and none of the rest", async () => {
    await classify(addMeal("m1", 0, [food("Pizza", 600)]), "Homemade pizza with Priya after her hospital visit");
    expect(analysisOf("m1")!.said_cues).toMatch(/home ?made/);
    expect(JSON.stringify(rows.food_quality_analyses)).not.toMatch(/priya|hospital/i);
    expect(analysisOf("m1")).toMatchObject({ question_status: "none" });
  });

  it("is made for the last 30 days when tracking is switched on", async () => {
    const mine = { adults_contact_id: "me", client_id: null };
    addMeal("old", 45, [food("Donut", 300)], mine);
    addMeal("recent", 5, [food("Donut", 300)], mine);
    await setGoal(db, { ...own, change: { enabled: true } });
    expect(rows.food_quality_analyses!.map((a) => [a.meal_log_id, a.trigger])).toEqual([["recent", "backfill"]]);
  });
});

describe("the question about a meal", () => {
  beforeEach(async () => {
    await setGoal(db, { ...coached, actor: COACH, change: { targetPercentage: 10 } });
    await classify(addMeal("m1", 0, [food("Pizza", 600)]));
  });
  const answer = (mealId: string, optionId: string, actor = CLIENT) => answerQuestion(db, { ...coached, actor, mealId, optionId });

  it("counts as not yet known until it's answered", async () => {
    expect(analysisOf("m1")).toMatchObject({ question_status: "open", unknown_kcal: 600, discretionary_kcal: 0 });
    const week = (await view()).data!.sevenDays;
    expect(week.maxPercentage).toBeGreaterThan(week.percentage ?? 0);
  });

  it("settles the meal when answered", async () => {
    const options = (analysisOf("m1")!.question as { options: Array<{ id: string }> }).options.map((o) => o.id);
    expect(options).toContain("homemade");
    const result = await answer("m1", "homemade");
    expect(result).toMatchObject({ ok: true, meal: { question: null, unknownKcal: 0 } });
    expect(analysisOf("m1")).toMatchObject({ question_status: "answered", source: "USER_CONFIRMED" });
    expect(await answer("m1", "homemade")).toMatchObject({ ok: false, kind: "invalid" });
  });

  it("can be skipped, which leaves the calories unknown", async () => {
    expect(await answer("m1", "skip")).toMatchObject({ ok: true, meal: { question: null, unknownKcal: 600 } });
    expect(analysisOf("m1")).toMatchObject({ question_status: "skipped", discretionary_kcal: 0 });
  });

  it("refuses an answer that wasn't offered", async () => {
    expect(await answer("m1", "nonsense")).toMatchObject({ ok: false, kind: "invalid" });
  });

  it("stops being asked once the same food has had the same answer twice, for this client only", async () => {
    await answer("m1", "homemade");
    expect(rows.food_quality_food_rules).toMatchObject([{ status: "learning", confirmations: 1 }]);
    await classify(addMeal("m2", 0, [food("Pizza", 600)]));
    expect(analysisOf("m2")).toMatchObject({ question_status: "open" });
    await answer("m2", "homemade");
    expect(rows.food_quality_food_rules).toMatchObject([{ status: "active", confirmations: 2, gym_client_id: "client-1" }]);
    await classify(addMeal("m3", 0, [food("Pizza", 600)]));
    expect(analysisOf("m3")).toMatchObject({ question_status: "none", unknown_kcal: 0, source: "SAVED_RULE" });

    await setGoal(db, { ...coached, contactId: "client-2", actor: COACH, change: { targetPercentage: 10 } });
    const theirs = addMeal("m4", 0, [food("Pizza", 600)], { client_id: "client-2" });
    await classifySavedMeal(db, { mealId: "m4", isAdults: false, entityId: "client-2", analysis: theirs as never, trigger: "ingestion" });
    expect(analysisOf("m4")).toMatchObject({ question_status: "open" });
  });
});

describe("corrections", () => {
  let key: string;
  beforeEach(async () => {
    await setGoal(db, { ...coached, actor: COACH, change: { targetPercentage: 10 } });
    await classify(addMeal("m1", 0, [food("Donut", 300, DONUT_LABEL), food("Boiled egg", 80)]));
    key = String((analysisOf("m1")!.components as Row[]).find((c) => c.name === "Donut")!.key);
  });
  const correct = (actor: GuidanceActor, input: Row) => correctFood(db, { ...coached, actor, input: { mealId: "m1", componentKey: key, ...input } });

  it("keeps the original, who changed it, when and why", async () => {
    expect(await correct(CLIENT, { category: "TRADITIONAL_PREPARATION", reason: "Baked at home" })).toMatchObject({ ok: true, meal: { discretionaryKcal: 0 } });
    expect(rows.food_quality_overrides).toMatchObject([
      { food_name: "Donut", category: "TRADITIONAL_PREPARATION", changed_by: "person", reason: "Baked at home", original: { category: "DISCRETIONARY", discretionaryCalories: 300 }, created_at: NOW.toISOString() },
    ]);
    expect(analysisOf("m1")!.original).toMatchObject({ quality: { discretionaryCalories: 300 } });
    expect((await view()).data!.sevenDays.discretionaryKcal).toBe(0);
  });

  it("gives a coach's correction the last word, and marks the meal checked", async () => {
    await correct(CLIENT, { category: "WHOLE_FOOD" });
    expect(await correct(COACH, { category: "DISCRETIONARY", discretionaryType: "desserts_sweets" })).toMatchObject({ ok: true, meal: { discretionaryKcal: 300, source: "COACH_CORRECTED", reviewStatus: "reviewed" } });
    expect(await correct(CLIENT, { category: "WHOLE_FOOD" })).toMatchObject({ ok: false, kind: "forbidden" });
    expect(rows.food_quality_overrides).toHaveLength(2);
  });

  it("survives the meal being edited", async () => {
    await correct(CLIENT, { category: "TRADITIONAL_PREPARATION" });
    const meal = rows.meal_logs[0];
    Object.assign(meal, { foods: [food("Donut", 200, DONUT_LABEL), food("Boiled egg", 160)], total_calories_min: 360, total_calories_max: 360 });
    await classify(meal, undefined, "correction");
    expect(analysisOf("m1")).toMatchObject({ total_kcal: 360, discretionary_kcal: 0 });
  });

  it("counts part of a food when asked, and refuses a share it isn't given", async () => {
    expect(await correct(CLIENT, { category: "MIXED", discretionaryShare: 0.5 })).toMatchObject({ ok: true, meal: { discretionaryKcal: 150 } });
    expect(await correct(CLIENT, { category: "MIXED" })).toMatchObject({ ok: false, kind: "invalid" });
    expect(await correct(CLIENT, { category: "UNKNOWN" })).toMatchObject({ ok: false, kind: "invalid" });
  });

  it("is remembered for this client when asked, until they say to forget it", async () => {
    await correct(CLIENT, { category: "TRADITIONAL_PREPARATION", applyToFuture: true });
    await classify(addMeal("m2", 0, [food("Donut", 300, DONUT_LABEL)]));
    expect(analysisOf("m2")).toMatchObject({ discretionary_kcal: 0, source: "SAVED_RULE" });
    const saved = (await view(CLIENT)).data!.savedFoods;
    expect(saved).toMatchObject([{ name: "Donut", byText: "you" }]);
    expect(await forgetFood(db, { ...coached, actor: CLIENT, ruleId: saved[0].id })).toEqual({ ok: true });
    await classify(addMeal("m3", 0, [food("Donut", 300, DONUT_LABEL)]));
    expect(analysisOf("m3")).toMatchObject({ discretionary_kcal: 300 });
  });

  it("changes only the one food in a meal from an older framework version", async () => {
    const old = analysisOf("m1")!;
    old.framework_version = "0.9";
    const egg = (old.components as Row[]).find((c) => c.name === "Boiled egg")!;
    egg.reason = "As version 0.9 had it.";
    await correct(COACH, { category: "TRADITIONAL_PREPARATION" });
    const after = analysisOf("m1")!;
    expect(after).toMatchObject({ framework_version: "0.9", discretionary_kcal: 0 });
    expect((after.components as Row[]).find((c) => c.name === "Boiled egg")).toMatchObject({ reason: "As version 0.9 had it." });
  });

  it("saves nothing when the correction can't be recorded", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    failing.push("food_quality_overrides.insert");
    expect(await correct(CLIENT, { category: "WHOLE_FOOD" })).toMatchObject({ ok: false, kind: "write_failed" });
    expect(analysisOf("m1")).toMatchObject({ discretionary_kcal: 300 });
  });
});

describe("the view", () => {
  it("is off until someone switches it on, and offers only what the reader may do", async () => {
    expect(await view()).toMatchObject({ state: "off", goal: null, data: null, permissions: { setTarget: true, enable: true, lock: true } });
    expect(await view(CLIENT)).toMatchObject({ state: "off", permissions: { setTarget: false, enable: false, lock: false, review: false } });
  });

  it("says who set the target, in the reader's terms", async () => {
    await setGoal(db, { ...coached, actor: COACH, change: { targetPercentage: 10 } });
    expect((await view(CLIENT)).goal).toMatchObject({ setByText: "your coach, Ravi", clientCanEdit: false });
    expect((await view(COACH)).goal).toMatchObject({ setByText: "you" });
  });

  it("uses the calorie goal the client already has", async () => {
    await setGoal(db, { ...coached, actor: COACH, change: { targetPercentage: 10 } });
    expect((await view()).dailyCalorieGoal).toBe(2000);
  });

  it("matches the Guidance target when the client is in Guidance", async () => {
    await setGoal(db, { ...coached, actor: COACH, change: { targetPercentage: 10 } });
    rows.nutrition_guidance.push({ gym_client_id: "client-1", mode: "guidance" });
    rows.nutrition_targets.push({ gym_client_id: "client-1", effective_from: "2026-12-01", effective_to: null, calories_kcal: 1800, protein_g: 90, carbs_g: 200, fat_g: 60, fiber_g: 28 });
    expect((await view()).dailyCalorieGoal).toBe(1800);
  });

  it("leaves out everything logged since the client paused sharing, but not from the client", async () => {
    await setGoal(db, { ...coached, actor: COACH, change: { targetPercentage: 10 } });
    await classify(addMeal("before", 2, [food("Apple", 100)]));
    await classify(addMeal("after", 0, [food("Donut", 300, DONUT_LABEL)]));
    rows.end_user_access_settings = [{ contact_id: "client-1", paused_at: "2026-12-14T00:00:00Z" }];
    const coachSees = (await view(COACH)).data!;
    expect(coachSees.sevenDays).toMatchObject({ totalKcal: 100, discretionaryKcal: 0 });
    expect(JSON.stringify(coachSees)).not.toMatch(/donut/i);
    expect((await view(CLIENT)).data!.sevenDays).toMatchObject({ totalKcal: 400, discretionaryKcal: 300 });
    const key = (analysisOf("after")!.components as Row[])[0].key;
    expect(await correctFood(db, { ...coached, actor: COACH, input: { mealId: "after", componentKey: key, category: "WHOLE_FOOD" } })).toMatchObject({ ok: false, kind: "not_found" });
  });

  it("gives the same figures for chosen dates, and refuses silly ones", async () => {
    await setGoal(db, { ...coached, actor: COACH, change: { targetPercentage: 10 } });
    await classify(addMeal("m1", 3, [food("Donut", 300, DONUT_LABEL), food("Apple", 700)]));
    const range = (from: string, to: string) => loadFoodQualityRange(db, { ...coached, actor: COACH, from, to });
    expect(await range("2026-12-10", "2026-12-13")).toMatchObject({ ok: true, range: { period: { percentage: 30, totalKcal: 1000 } } });
    expect(await range("2026-12-13", "2026-12-10")).toMatchObject({ ok: false, kind: "invalid" });
    expect(await range("2026-01-01", "2026-12-10")).toMatchObject({ ok: false, kind: "invalid" });
  });
});

describe("the coach's table", () => {
  it("lists this coach's clients with their targets, and nobody else's", async () => {
    await setGoal(db, { ...coached, actor: COACH, change: { targetPercentage: 10 } });
    for (const [i, kcal] of [300, 200, 100].entries()) await classify(addMeal(`m${i}`, i, [food("Donut", kcal, DONUT_LABEL), food("Apple", 1000 - kcal)]));
    const result = await loadFoodQualityOverview(db, { coachProfileId: "coach-1", now: NOW });
    if (!result.ok) throw new Error(result.kind);
    expect(result.overview.clients.map((c) => c.clientId)).toEqual(["client-1", "client-2"]);
    expect(result.overview.clients[0]).toMatchObject({ enabled: true, targetPercentage: 10, sevenDays: { percentage: 20, difference: 10 }, status: "above_target", individuallySet: true });
    expect(result.overview.clients[1]).toMatchObject({ enabled: false, targetPercentage: null, status: null });
  });

  it("leaves out meals logged since a client paused sharing", async () => {
    await setGoal(db, { ...coached, actor: COACH, change: { targetPercentage: 10 } });
    await classify(addMeal("m1", 0, [food("Donut", 300, DONUT_LABEL)]));
    rows.end_user_access_settings = [{ contact_id: "client-1", paused_at: "2026-12-14T00:00:00Z" }];
    const result = await loadFoodQualityOverview(db, { coachProfileId: "coach-1", now: NOW });
    expect(result).toMatchObject({ ok: true, overview: { clients: [{ sharingPaused: true, sevenDays: { percentage: null }, mealsToReview: 0 }, {}] } });
  });
});

describe("the backfill", () => {
  beforeEach(async () => {
    await setGoal(db, { ...coached, actor: COACH, change: { targetPercentage: 10 } });
    addMeal("a", 3, [food("Donut", 300)]);
    addMeal("b", 2, [food("Pizza", 600)]);
    addMeal("c", 1, [food("Apple", 100)]);
    addMeal("theirs", 1, [food("Donut", 300)], { client_id: "client-2" });
  });
  const run = (opts: Partial<Parameters<typeof backfillFoodQuality>[1]>) => backfillFoodQuality(db, { dryRun: true, limit: 100, days: 30, now: NOW, ...opts });

  it("says what it would do and writes nothing unless told to", async () => {
    expect(await run({})).toMatchObject({ people: 1, toClassify: 3, written: 0, discretionaryKcal: 300, unknownKcal: 600, partlyUnknown: 1, estimatedAiCostUsd: 0 });
    expect(rows.food_quality_analyses ?? []).toHaveLength(0);
  });

  it("carries on where it stopped, never touching the meals themselves", async () => {
    const before = JSON.stringify(rows.meal_logs);
    expect(await run({ dryRun: false, limit: 2 })).toMatchObject({ written: 2, failed: 0 });
    expect(rows.food_quality_analyses!.map((a) => a.meal_log_id).sort()).toEqual(["b", "c"]);
    expect(await run({ dryRun: false })).toMatchObject({ toClassify: 1, written: 1, alreadyDone: 2 });
    expect(await run({ dryRun: false })).toMatchObject({ toClassify: 0, written: 0 });
    expect(rows.food_quality_analyses!.every((a) => a.gym_client_id === "client-1")).toBe(true);
    expect(JSON.stringify(rows.meal_logs)).toBe(before);
  });

  it("redoes an older version only when asked, and keeps corrections", async () => {
    await run({ dryRun: false });
    const key = (analysisOf("a")!.components as Row[])[0].key;
    await correctFood(db, { ...coached, actor: COACH, input: { mealId: "a", componentKey: key, category: "WHOLE_FOOD" } });
    for (const a of rows.food_quality_analyses!) Object.assign(a, { framework_version: "0.9", input_hash: "old" });
    expect(await run({ dryRun: false })).toMatchObject({ toClassify: 0 });
    expect(await run({ dryRun: false, reclassify: true })).toMatchObject({ toClassify: 3, written: 3 });
    expect(analysisOf("a")).toMatchObject({ framework_version: "1.0", discretionary_kcal: 0, source: "COACH_CORRECTED" });
  });
});
