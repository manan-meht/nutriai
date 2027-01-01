import { assessMeal, parseAiLabel, apportion, foodKey, materialityThreshold, type AiFoodQualityLabel, type AssessableFood, type MealFoodQuality } from "@nutriai/dashboard-core";

import { AMBIGUOUS, DATASET, ZERO_CALORIE } from "./food-quality-dataset";

const meal = (foods: AssessableFood[], extra: Partial<Parameters<typeof assessMeal>[0]> = {}): MealFoodQuality =>
  assessMeal({ foods, totalCalories: foods.reduce((s, f) => s + f.calories, 0), ...extra });
const pct = (m: MealFoodQuality) => Math.round((m.discretionaryCalories / m.totalCalories) * 10_000) / 100;
const label = (over: Partial<AiFoodQualityLabel> = {}): AiFoodQualityLabel => ({
  novaGroup: null, category: null, discretionaryType: null, preparation: "unknown", brand: null, basis: "visible", confidence: "MEDIUM", parts: [], ...over,
});

describe("the reference dataset", () => {
  it("has at least 100 different foods", () => {
    expect(new Set(DATASET.map((d) => d.name.toLowerCase())).size).toBeGreaterThanOrEqual(100);
  });

  it.each(DATASET.map((d) => [`${d.name}${d.said ? ` ("${d.said}")` : ""}`, d] as const))("%s", (_name, d) => {
    const kcal = d.kcal ?? 400;
    const m = meal([{ name: d.name, calories: kcal, proteinG: d.proteinG }], { said: d.said });
    const counts = m.unknownCalories > 0 ? "unknown" : m.discretionaryCalories === 0 ? "none" : m.discretionaryCalories === kcal ? "all" : "part";
    expect({ name: d.name, counts }).toEqual({ name: d.name, counts: d.counts });
    if (d.category) expect(m.classification).toBe(d.category);
    if (d.nova !== undefined) expect(m.components[0].novaGroup).toBe(d.nova);
    // Always: the parts add up, and nothing counts twice.
    expect(m.components.reduce((s, c) => s + c.calories, 0)).toBe(kcal);
    expect(m.discretionaryCalories + m.unknownCalories).toBeLessThanOrEqual(kcal);
  });

  it("gives every zero-calorie drink zero discretionary calories", () => {
    for (const d of ZERO_CALORIE) expect(meal([{ name: d.name, calories: 5 }]).discretionaryCalories).toBe(0);
  });
});

describe("the worked examples", () => {
  it("1: a homemade pizza with industrial sausage is 17.65%", () => {
    const m = meal([
      { name: "Fresh pizza dough", calories: 400 },
      { name: "Tomato sauce", calories: 50 },
      { name: "Mozzarella", calories: 200 },
      { name: "Vegetables", calories: 50 },
      { name: "Industrial processed sausage", calories: 150 },
    ]);
    expect([m.totalCalories, m.discretionaryCalories, pct(m)]).toEqual([850, 150, 17.65]);
    expect(m.classification).toBe("MIXED");
    expect(m.reason).toBe("Industrial processed sausage contributes 150 discretionary calories.");
  });

  it("1b: the same pizza as one item with the model's parts", () => {
    const m = meal([
      {
        name: "Homemade sausage pizza",
        calories: 850,
        ai: label({
          preparation: "homemade",
          parts: [
            { name: "Fresh pizza dough", calories: 400, novaGroup: 3, category: "TRADITIONAL_PREPARATION", discretionaryType: null },
            { name: "Tomato sauce", calories: 50, novaGroup: 3, category: "TRADITIONAL_PREPARATION", discretionaryType: null },
            { name: "Mozzarella", calories: 200, novaGroup: 3, category: "TRADITIONAL_PREPARATION", discretionaryType: null },
            { name: "Vegetables", calories: 50, novaGroup: 1, category: "WHOLE_FOOD", discretionaryType: null },
            { name: "Industrial sausage", calories: 150, novaGroup: 4, category: "DISCRETIONARY", discretionaryType: "industrial_convenience" },
          ],
        }),
      },
    ]);
    expect([m.totalCalories, m.discretionaryCalories, m.upfCalories]).toEqual([850, 150, 150]);
  });

  it("2: breakfast with a Coca-Cola is 25.93%", () => {
    const m = meal([{ name: "Eggs", calories: 150 }, { name: "Wholegrain toast", calories: 180 }, { name: "Butter", calories: 70 }, { name: "Coca-Cola", calories: 140 }]);
    expect([m.totalCalories, m.discretionaryCalories, pct(m)]).toEqual([540, 140, 25.93]);
  });

  it("3: coffee with added sugar is 27.59%", () => {
    const m = meal([{ name: "Espresso", calories: 5 }, { name: "Milk", calories: 100 }, { name: "Added sugar", calories: 40 }]);
    expect([m.totalCalories, m.discretionaryCalories, pct(m)]).toEqual([145, 40, 27.59]);
  });

  it("4: a traditional Margherita counts nothing", () => {
    const m = meal([{ name: "Traditional Margherita pizza", calories: 800 }], { said: "flour, yeast, water, salt, tomatoes, olive oil, basil and mozzarella" });
    expect([m.totalCalories, m.discretionaryCalories, m.unknownCalories]).toEqual([800, 0, 0]);
  });

  it("5: an industrial cheese burst pizza counts whole, and its parts don't count again", () => {
    const m = meal([
      {
        name: "Commercial cheese burst pizza",
        calories: 800,
        ai: label({ parts: [{ name: "Crust", calories: 400, novaGroup: 4, category: "DISCRETIONARY", discretionaryType: "fast_food" }, { name: "Cheese sauce", calories: 400, novaGroup: 4, category: "DISCRETIONARY", discretionaryType: "fast_food" }] }),
      },
    ]);
    expect([m.totalCalories, m.discretionaryCalories, m.components.length]).toEqual([800, 800, 1]);
    expect(m.classification).toBe("DISCRETIONARY");
  });

  it("6: a protein smoothie counts only the Oreos", () => {
    const m = meal([{ name: "Banana", calories: 100 }, { name: "Milk", calories: 120 }, { name: "Whey protein", calories: 120 }, { name: "Oreo biscuits", calories: 150 }]);
    expect([m.totalCalories, m.discretionaryCalories]).toEqual([490, 150]);
  });
});

describe("two separate dimensions", () => {
  it("whey protein is NOVA 4 and counts nothing", () => {
    const m = meal([{ name: "Whey protein", calories: 120 }]);
    expect([m.upfCalories, m.discretionaryCalories]).toEqual([120, 0]);
  });

  it("homemade cake counts without being NOVA 4", () => {
    const m = meal([{ name: "Homemade cake", calories: 350 }]);
    expect([m.upfCalories, m.discretionaryCalories]).toEqual([0, 350]);
  });

  it("totals alcohol by itself as well", () => {
    const m = meal([{ name: "Beer", calories: 150 }, { name: "Peanuts", calories: 180 }]);
    expect([m.alcoholCalories, m.discretionaryCalories]).toEqual([150, 150]);
  });
});

describe("uncertainty", () => {
  it("leaves an unidentified pizza unknown and asks one question", () => {
    const m = meal([{ name: "Pizza", calories: 700 }, { name: "Burger", calories: 300 }]);
    expect([m.discretionaryCalories, m.unknownCalories, m.confidence]).toEqual([0, 1000, "LOW"]);
    expect(m.question).toMatchObject({ id: "pizza", componentKey: "pizza", text: "Was this pizza homemade, from a local restaurant or from a fast-food chain?" });
    expect(m.question!.options.map((o) => o.label)).toEqual(["Homemade", "Local restaurant", "Fast-food chain", "Not sure"]);
  });

  it("says so in words", () => {
    expect(meal([{ name: "Pizza", calories: 700 }]).reason).toBe("Up to 700 more could count, because we can't tell how the pizza was made.");
  });

  it.each([["homemade", 0], ["local_restaurant", 0], ["fast_food_chain", 700]])("an answer of %s settles it", (optionId, expected) => {
    const m = meal([{ name: "Pizza", calories: 700 }], { answers: [{ questionId: "pizza", componentKey: "pizza", optionId }] });
    expect([m.discretionaryCalories, m.unknownCalories, m.question, m.confidence]).toEqual([expected, 0, null, "HIGH"]);
  });

  it("'Not sure' keeps it unknown and isn't asked again", () => {
    const m = meal([{ name: "Pizza", calories: 700 }], { answers: [{ questionId: "pizza", componentKey: "pizza", optionId: "not_sure" }] });
    expect([m.unknownCalories, m.question]).toEqual([700, null]);
  });

  it("asks only when it could matter: 100 kcal, or 5% of the daily goal if that's less", () => {
    expect(materialityThreshold(2500)).toBe(100);
    expect(materialityThreshold(1400)).toBe(70);
    expect(materialityThreshold(null)).toBe(100);
    expect(meal([{ name: "Pizza", calories: 80 }]).question).toBeNull();
    expect(meal([{ name: "Pizza", calories: 80 }], { dailyCalorieGoal: 1400 }).question).not.toBeNull();
  });

  it("takes the usual sugar in a small tea as an estimate, without asking", () => {
    const m = meal([{ name: "Masala chai", calories: 100 }]);
    expect([m.discretionaryCalories, m.unknownCalories, m.question]).toEqual([30, 0, null]);
    expect(m.components[1]).toMatchObject({ confidence: "LOW", reason: "An estimate, based on how this is usually made." });
  });

  it("asks about a big one, and only doubts the sugar", () => {
    const m = meal([{ name: "Latte", calories: 260 }]);
    expect(m.unknownCalories).toBe(130);
    expect(m.question).toMatchObject({ id: "coffee", componentKey: "latte", text: "Did your coffee contain added sugar or syrup?" });
    const answered = meal([{ name: "Latte", calories: 260 }], { answers: [{ questionId: "coffee", componentKey: "latte", optionId: "sugar" }] });
    expect([answered.discretionaryCalories, answered.unknownCalories]).toEqual([78, 0]);
  });

  it("a small unknown with no usual value stays unknown rather than passing as fine", () => {
    const m = meal([{ name: "Pizza", calories: 80 }, { name: "Rice", calories: 400 }]);
    expect([m.discretionaryCalories, m.unknownCalories]).toEqual([0, 80]);
  });
});

describe("the food model's labels", () => {
  it("are used for foods the rules don't know, never at full confidence from a photo", () => {
    const m = meal([{ name: "Zunka bhakar platter", calories: 400, ai: label({ category: "TRADITIONAL_PREPARATION", novaGroup: 3, confidence: "HIGH" }) }, { name: "Xyzzy crunch", calories: 200, ai: label({ category: "DISCRETIONARY", discretionaryType: "packaged_snacks", novaGroup: 4, confidence: "HIGH", basis: "label" }) }]);
    expect([m.discretionaryCalories, m.unknownCalories]).toEqual([200, 0]);
    expect(m.components[1]).toMatchObject({ source: "AI", confidence: "HIGH", discretionaryType: "packaged_snacks" });
  });

  it("can't overrule a food the rules are sure of", () => {
    const m = meal([{ name: "Almonds", calories: 200, ai: label({ category: "DISCRETIONARY", confidence: "HIGH" }) }, { name: "Coca-Cola", calories: 140, ai: label({ category: "FUNCTIONAL_PROCESSED", confidence: "HIGH" }) }]);
    expect(m.discretionaryCalories).toBe(140);
  });

  it("settle where a pizza came from only when the model isn't guessing", () => {
    const seen = meal([{ name: "Pizza", calories: 700, ai: label({ preparation: "fast_food_chain", brand: "Domino's", confidence: "HIGH" }) }]);
    expect([seen.discretionaryCalories, seen.confidence]).toEqual([700, "MEDIUM"]);
    const guessed = meal([{ name: "Pizza", calories: 700, ai: label({ preparation: "homemade", confidence: "LOW", basis: "guess" }) }]);
    expect(guessed.unknownCalories).toBe(700);
  });

  it("with low confidence leave the food unknown and ask", () => {
    const m = meal([{ name: "Zorblax", calories: 300, ai: label({ category: "WHOLE_FOOD", confidence: "LOW" }) }]);
    expect([m.unknownCalories, m.question?.id]).toEqual([300, "preparation"]);
  });

  it("are checked before use: anything malformed becomes unknown", () => {
    expect(parseAiLabel(null)).toBeNull();
    expect(parseAiLabel("DISCRETIONARY")).toBeNull();
    const l = parseAiLabel({ nova_group: 9, category: "junk", discretionary_type: "cheating", confidence: "very", preparation: 3, basis: {}, parts: [{ name: "", calories: 5 }, { name: "Cheese", calories: -4 }, { name: "Dough", calories: "300" }, null] });
    expect(l).toEqual({ novaGroup: null, category: null, discretionaryType: null, preparation: "unknown", brand: null, basis: "guess", confidence: "LOW", parts: [{ name: "Dough", calories: 300, novaGroup: null, category: null, discretionaryType: null }] });
  });
});

describe("corrections and saved foods", () => {
  it("a correction wins over everything, for that component only", () => {
    const m = meal([{ name: "Samosa", calories: 250 }, { name: "Coca-Cola", calories: 140 }], {
      overrides: [{ componentKey: "samosa", category: "TRADITIONAL_PREPARATION", discretionaryType: null, novaGroup: 3, discretionaryShare: null, by: "coach" }],
    });
    expect(m.discretionaryCalories).toBe(140);
    expect(m.source).toBe("COACH_CORRECTED");
  });

  it("a saved food is used without asking, unless this one is plainly different", () => {
    const rules = [{ id: "r", foodKey: foodKey("Pizza"), displayName: "Pizza", brand: null, variant: null, preparation: "homemade" as const, country: null, category: "TRADITIONAL_PREPARATION" as const, discretionaryType: null, novaGroup: 3 as const, discretionaryShare: null, by: "person" as const }];
    expect(meal([{ name: "Pizza", calories: 700 }], { rules })).toMatchObject({ discretionaryCalories: 0, unknownCalories: 0, question: null, source: "SAVED_RULE" });
    expect(meal([{ name: "Pizza", calories: 700 }], { rules, said: "pizza from Pizza Hut" }).discretionaryCalories).toBe(700);
  });

  it("can count part of a food", () => {
    const m = meal([{ name: "Trifle bowl", calories: 300 }], { overrides: [{ componentKey: "trifle bowl", category: "MIXED", discretionaryType: "desserts_sweets", novaGroup: null, discretionaryShare: 0.4, by: "person" }] });
    expect(m.discretionaryCalories).toBe(120);
  });
});

describe("reconciling calories", () => {
  it("scales the foods to the meal's total", () => {
    const m = meal([{ name: "Rice", calories: 300 }, { name: "Coca-Cola", calories: 100 }], { totalCalories: 200 });
    expect([m.totalCalories, m.discretionaryCalories]).toEqual([200, 50]);
  });

  it("never lets discretionary calories pass the total, whatever comes in", () => {
    for (const total of [0, 1, 7, 333, 999]) {
      for (const calories of [0, 1, 50, 5000, NaN, -20]) {
        const m = assessMeal({ foods: [{ name: "Cake", calories }, { name: "Chips", calories: calories * 2 }, { name: "Pizza", calories }], totalCalories: total });
        expect(m.discretionaryCalories + m.unknownCalories).toBeLessThanOrEqual(total);
        expect(m.components.reduce((s, c) => s + c.calories, 0)).toBe(total);
      }
    }
  });

  it("shares whole calories out exactly", () => {
    expect(apportion([1, 1, 1], 100)).toEqual([34, 33, 33]);
    expect(apportion([], 100)).toEqual([]);
    expect(apportion([0, 0], 5)).toEqual([3, 2]);
  });

  it("a meal with calories and no foods is unknown, not clean", () => {
    expect(assessMeal({ foods: [], totalCalories: 500 })).toMatchObject({ classification: "UNKNOWN", unknownCalories: 500, discretionaryCalories: 0 });
  });
});

it("has no wording that judges the food or the person", () => {
  const text = DATASET.concat(AMBIGUOUS).map((d) => { const m = meal([{ name: d.name, calories: 400 }], { said: d.said }); return [m.reason, ...m.components.map((c) => c.reason), m.question?.text ?? ""].join(" "); }).join(" ");
  expect(text).not.toMatch(/junk|unhealthy|\bbad\b|cheat|guilt|naughty/i);
});
