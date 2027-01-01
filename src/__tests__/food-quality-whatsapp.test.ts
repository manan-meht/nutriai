import { assessMeal, isPreparationRemark, readAnswer, readFoodQualityQuery } from "@nutriai/dashboard-core";

import { setGoal } from "@/lib/food-quality/goals";
import { classifySavedMeal } from "@/lib/food-quality/record";
import { foodQualityReply, loadWhatsAppFoodQuality, mealLine, mealQuestion, todayLine } from "@/lib/food-quality/whatsapp";

import { makeGuidanceDb, type GuidanceRows, type Row } from "./helpers/guidance-db";

// Food Quality over WhatsApp: what gets added to a meal's reply, which
// messages it answers, and above all which ones it leaves alone. A new meal
// mistaken for an answer would be a lost meal.

const pizza = assessMeal({ foods: [{ name: "Pizza", calories: 600 }], totalCalories: 600 });
const donut = assessMeal({ foods: [{ name: "Donut", calories: 304 }], totalCalories: 304 });
const dal = assessMeal({ foods: [{ name: "Dal", calories: 200 }, { name: "Rice", calories: 200 }], totalCalories: 400 });

describe("the reply to a meal", () => {
  it("mentions discretionary calories only when there are some", () => {
    expect(mealLine(donut)).toBe("Includes about 300 discretionary kcal.");
    expect(mealLine(dal)).toBeNull();
    expect(mealLine(pizza)).toBeNull();
    expect(mealLine(null)).toBeNull();
  });

  it("asks one question, with numbered answers and a way to ignore it", () => {
    expect(mealQuestion(pizza)).toBe(
      "Was this pizza homemade, from a local restaurant or from a fast-food chain?\n1. Homemade\n2. Local restaurant\n3. Fast-food chain\n4. Not sure\n_Reply with a number, or ignore this to skip it._"
    );
    expect(mealQuestion(donut)).toBeNull();
  });
});

describe("reading an answer", () => {
  const question = pizza.question!;
  it.each([
    ["1", "homemade"],
    ["(3)", "fast_food_chain"],
    ["Local restaurant", "local_restaurant"],
    ["This was homemade.", "homemade"],
    ["the pizza was homemade", "homemade"],
    ["from Domino's", "fast_food_chain"],
    ["not sure", "not_sure"],
    ["I don't know", "not_sure"],
  ])("understands %s", (text, id) => expect(readAnswer(question, text)).toBe(id));

  it.each(["homemade paneer tikka", "2 rotis and dal", "7", "I had a homemade sandwich and a banana", "no", "undo", "skip", "500 g chicken", "thanks"])("leaves %s alone", (text) =>
    expect(readAnswer(question, text)).toBeNull()
  );
});

describe("a remark about how it was made", () => {
  it("is one only when it says nothing else", () => {
    expect(isPreparationRemark("This was homemade.", ["Brownie"])).toBe(true);
    expect(isPreparationRemark("the brownie was made at home", ["Brownie"])).toBe(true);
    for (const text of ["homemade dosa", "This was homemade with extra butter", "no sugar", "brownie", "it was 2 brownies"]) expect(isPreparationRemark(text, ["Brownie"])).toBe(false);
  });
});

describe("questions about it", () => {
  it.each([
    ["How much junk food have I eaten this week?", { kind: "amount", period: "week" }],
    ["How many discretionary calories have I consumed?", { kind: "amount", period: "week" }],
    ["how many discretionary calories today", { kind: "amount", period: "today" }],
    ["Am I within my food quality target?", { kind: "target" }],
    ["What is my weekly food quality target?", { kind: "target" }],
    ["What are my biggest sources of discretionary calories?", { kind: "sources" }],
    ["Why did you classify this pizza as discretionary?", { kind: "why" }],
    ["Change this classification.", { kind: "change" }],
  ])("recognises %s", (text, query) => expect(readFoodQualityQuery(text)).toEqual(query));

  it.each([
    "How many calories in a banana?",
    "What should I eat for dinner?",
    "Am I within my calorie target?",
    "How much protein have I had today?",
    "2 idlis and sambar",
    "had some junk food, burger and fries",
    "change this to dinner",
    "Is this healthy?",
  ])("leaves %s to the rest of the bot", (text) => expect(readFoodQualityQuery(text)).toBeNull());
});

describe("a conversation", () => {
  const NOW = new Date("2026-12-15T12:00:00Z");
  let rows: GuidanceRows;
  let db: ReturnType<typeof makeGuidanceDb>;
  const subject = { contactType: "gym", contactId: "client-1" } as const;
  const load = () => loadWhatsAppFoodQuality(db, { subject, ownerProfileId: "coach-1", timezone: "Asia/Kolkata" });

  async function log(id: string, name: string, kcal: number, daysAgo = 0) {
    const meal: Row = {
      id,
      client_id: "client-1",
      logged_at: new Date(Date.parse("2026-12-15T07:00:00.000Z") - daysAgo * 86_400_000).toISOString(),
      foods: [{ name, calories_min: kcal, calories_max: kcal }],
      total_calories_min: kcal,
      total_calories_max: kcal,
    };
    rows.meal_logs.push(meal);
    await classifySavedMeal(db, { mealId: id, isAdults: false, entityId: "client-1", analysis: meal as never, trigger: "ingestion" });
  }
  async function say(text: string, mealId = "m1", savedAt = "2026-12-15T11:30:00.000Z") {
    const fq = await load();
    return foodQualityReply(db, fq!, { text, recent: { mealId, savedAt }, now: NOW });
  }
  const analysis = () => rows.food_quality_analyses![0];

  beforeEach(async () => {
    process.env.FOOD_QUALITY_ENABLED = "true";
    rows = {
      adults_contacts: [],
      gym_clients: [{ id: "client-1", trainer_id: "coach-1", full_name: "Asha Iyer", timezone: "Asia/Kolkata", custom_macro_targets: { calories: { target: 2000 } } }],
      nutrition_policy_versions: [],
      nutrition_guidance: [],
      nutrition_guidance_screening: [],
      nutrition_targets: [],
      meal_logs: [],
      profiles: [{ id: "coach-1", full_name: "Ravi Menon" }],
    };
    db = makeGuidanceDb(rows);
    await setGoal(db, { contactId: "client-1", contactType: "gym", actor: { kind: "caregiver", profileId: "coach-1" }, change: { targetPercentage: 10 }, now: new Date("2026-12-01T12:00:00Z") });
  });
  afterEach(() => {
    delete process.env.FOOD_QUALITY_ENABLED;
  });

  it("isn't there for someone without it", async () => {
    delete process.env.FOOD_QUALITY_ENABLED;
    expect(await load()).toBeNull();
    process.env.FOOD_QUALITY_ENABLED = "true";
    rows.food_quality_goals![0].enabled = false;
    expect(await load()).toBeNull();
  });

  it("takes an answer to the question it asked", async () => {
    await log("m1", "Pizza", 600);
    expect(await say("3")).toBe("Thanks. This meal includes about 600 kcal discretionary.");
    expect(analysis()).toMatchObject({ question_status: "answered", discretionary_kcal: 600 });
    // The same number again is no longer an answer to anything.
    expect(await say("3")).toBeNull();
  });

  it("stops listening for it after twelve hours", async () => {
    await log("m1", "Pizza", 600);
    expect(await say("1", "m1", "2026-12-14T20:00:00.000Z")).toBeNull();
    expect(analysis()).toMatchObject({ question_status: "open" });
  });

  it("believes the person about a meal it had already classified", async () => {
    await log("m1", "Pizza", 600);
    await say("3");
    await log("m2", "Burger", 500);
    expect(await say("This was homemade.", "m2")).toBe("Thanks. Nothing in this meal counts as discretionary.");
  });

  it("says why, and how to change it", async () => {
    await log("m1", "Donut", 300);
    expect(await say("Why did you classify this donut as discretionary?")).toMatch(/^Donut: .+ About 300 kcal of it counts as discretionary\./);
    expect(await say("Change this classification.")).toMatch(/Reply \*don't count it\*/);
    expect(await say("don't count it")).toBe("Done, I've changed Donut. Nothing in this meal counts as discretionary.");
    expect(rows.food_quality_overrides).toMatchObject([{ food_name: "Donut", changed_by: "person" }]);
    expect(await say("count it")).toBe("Done, I've changed Donut. This meal includes about 300 kcal discretionary.");
  });

  it("gives the week, the target and the sources from the same sums as the app", async () => {
    await log("m1", "Donut", 300);
    await log("m2", "Apple", 1700, 1);
    await log("m3", "Dal", 1000, 2);
    expect(await say("How much junk food have I eaten this week?")).toBe("About 300 kcal discretionary in the last 7 days, which is 10% of 3,000 kcal.\nYou're right at your target.");
    expect(await say("What is my weekly food quality target?")).toMatch(/under 10% of your calories\. Approximately 200 kcal per day or 1,400 kcal per week\./);
    expect(await say("What are my biggest sources of discretionary calories?")).toBe("Your biggest sources in the last 7 days:\n1. Donut: about 300 kcal");
    expect(await todayLine(db, (await load())!, NOW)).toBe("Discretionary: about 300 kcal (100%).");
  });

  it("never says any of the words the product doesn't use", async () => {
    await log("m1", "Donut", 300);
    for (const q of ["How much junk food have I eaten this week?", "Am I within my food quality target?", "why is this donut discretionary?", "change this classification"]) {
      expect(await say(q)).not.toMatch(/junk|unhealthy|bad food|cheat|guilt/i);
    }
  });

  it("leaves everything else to the meal logger", async () => {
    await log("m1", "Pizza", 600);
    for (const text of ["2 idlis and sambar", "homemade dosa", "undo", "no", "yes", "it was only half the pizza", "lunch"]) expect(await say(text)).toBeNull();
    expect(analysis()).toMatchObject({ question_status: "open" });
  });
});
