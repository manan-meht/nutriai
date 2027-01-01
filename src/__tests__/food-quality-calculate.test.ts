import {
  addDays,
  assessMeal,
  biggestContributors,
  categoryBreakdown,
  dailyTrend,
  foodQualityInsights,
  coachingOpportunities,
  goalOn,
  parseTargetPercentage,
  planningBudget,
  planningBudgetText,
  statusLine,
  summarizePeriod,
  weekOverWeek,
  type FoodQualityGoal,
  type FoodQualityMeal,
} from "@nutriai/dashboard-core";

const TODAY = "2027-01-10";
const day = (n: number) => addDays(TODAY, n);
let id = 0;
/** A meal of `total` kcal, `disc` of it discretionary and `unknown` open. */
function m(date: string, total: number, disc = 0, unknown = 0, extra: Partial<FoodQualityMeal> = {}): FoodQualityMeal {
  return {
    mealId: `m${++id}`, localDate: date, localHour: 13, totalKcal: total,
    quality: { totalKcal: total, discretionaryKcal: disc, unknownKcal: unknown, upfKcal: disc, novaUnknownKcal: 0, alcoholKcal: 0, components: [] },
    ...extra,
  };
}
const goal = (pct: number, from: string, to: string | null = null, extra: Partial<FoodQualityGoal> = {}): FoodQualityGoal => ({
  id: `g${from}`, targetPercentage: pct, enabled: true, setBy: "self", setByName: null, clientCanEdit: true, effectiveFrom: from, effectiveTo: to, origin: "individual", createdAt: `${from}T00:00:00Z`, ...extra,
});
const week = (meals: FoodQualityMeal[], goals = [goal(10, "2026-01-01")]) => summarizePeriod({ meals, goals, from: day(-6), to: TODAY });

describe("percentages", () => {
  it("matches the worked week: 1,200 of 13,000 kcal is 9.23%", () => {
    const meals = [...Array(6)].map((_, i) => m(day(-i), 2000, 200)).concat(m(day(-6), 1000, 0));
    expect(week(meals)).toMatchObject({ totalKcal: 13_000, discretionaryKcal: 1_200, percentage: 9.23, status: "within_target" });
  });

  it("divides calories by calories, and never averages the days", () => {
    // 50% of a 300 kcal day and 0% of two 3,000 kcal days: 2.38%, not 16.7%.
    const p = week([m(day(0), 300, 150), m(day(-1), 3000), m(day(-2), 3000)]);
    expect(p.percentage).toBe(2.38);
  });

  it("keeps the ultra-processed percentage separate", () => {
    const whey = m(day(0), 1000, 0);
    whey.quality!.upfKcal = 200;
    expect(week([whey])).toMatchObject({ percentage: 0, upfPercentage: 20 });
  });

  it("handles days and weeks with no calories", () => {
    expect(week([])).toMatchObject({ percentage: null, maxPercentage: null, status: "insufficient_data", classifiedShare: null });
    expect(week([m(day(0), 0)])).toMatchObject({ percentage: null, status: "insufficient_data" });
  });

  it("is recalculated when a meal is edited or deleted", () => {
    const meals = [m(day(0), 1000, 300), m(day(-1), 1000), m(day(-2), 1000)];
    expect(week(meals).percentage).toBe(10);
    expect(week(meals.slice(1)).percentage).toBe(0);
    // Halved somewhere that didn't reclassify it: the share carries over.
    expect(week([{ ...meals[0], totalKcal: 500 }, meals[1], meals[2]])).toMatchObject({ discretionaryKcal: 150, percentage: 6 });
  });

  it("never counts more than was eaten", () => {
    const odd = m(day(0), 100, 500, 500);
    odd.quality!.totalKcal = 100;
    expect(week([odd])).toMatchObject({ discretionaryKcal: 100, unknownKcal: 0 });
  });
});

describe("status", () => {
  const days = (disc: number, unknown = 0, n = 7) => [...Array(n)].map((_, i) => m(day(-i), 1000, disc, unknown));
  it.each([
    ["within", 70, 0, "within_target"],
    ["just within, like 9.8% of 10%", 98, 0, "within_target"],
    ["at", 100, 0, "at_target"],
    ["above", 184, 0, "above_target"],
    ["open foods could tip it over", 70, 60, "needs_review"],
    ["open foods can't tip it over", 50, 30, "within_target"],
    ["above whatever the open foods are", 150, 200, "above_target"],
    ["mostly unclassified", 0, 700, "insufficient_data"],
  ])("%s", (_n, disc, unknown, expected) => {
    expect(week(days(disc, unknown)).status).toBe(expected);
  });

  it("isn't compliant on too few logged days: a missing day isn't a clean day", () => {
    const p = week(days(0, 0, 2));
    expect(p).toMatchObject({ percentage: 0, status: "insufficient_data", loggedDays: 2, loggedShare: 0.29 });
  });

  it("an unclassified meal is unknown, never zero", () => {
    const meals = [...days(0, 0, 3), m(day(-3), 1000, 0, 0, { quality: null })];
    expect(week(meals)).toMatchObject({ unknownKcal: 1000, unclassifiedMeals: 1, percentage: 0, maxPercentage: 25, classifiedShare: 0.75, status: "needs_review" });
  });

  it("today needs only one meal", () => {
    expect(summarizePeriod({ meals: [m(TODAY, 500, 10)], goals: [goal(10, TODAY)], from: TODAY, to: TODAY }).status).toBe("within_target");
  });
});

describe("targets over time", () => {
  const goals = [goal(20, day(-3)), goal(10, day(-20), day(-3))];

  it("uses the target that applied on the day", () => {
    expect(goalOn(goals, day(-4))?.targetPercentage).toBe(10);
    expect(goalOn(goals, day(-3))?.targetPercentage).toBe(20);
    expect(goalOn(goals, day(-21))).toBeNull();
  });

  it("weighs them by calories when the target changed mid-period", () => {
    // 3 days × 1,000 kcal at 10% and 4 × 2,000 at 20%.
    const meals = [-6, -5, -4].map((d) => m(day(d), 1000)).concat([-3, -2, -1, 0].map((d) => m(day(d), 2000)));
    expect(week(meals, goals)).toMatchObject({ targetPercentage: 17.27, targetChanged: true });
  });

  it("leaves an earlier period judged by its earlier target", () => {
    const meals = [...Array(7)].map((_, i) => m(day(-10 - i), 1000, 150));
    expect(summarizePeriod({ meals, goals, from: day(-16), to: day(-10) })).toMatchObject({ targetPercentage: 10, status: "above_target" });
  });

  it("a target replaced the same day never applied", () => {
    const same = [goal(15, TODAY), { ...goal(5, TODAY), id: "x", effectiveTo: TODAY }];
    expect(goalOn(same, TODAY)?.targetPercentage).toBe(15);
  });

  it("keeps history when it's switched off, and has no target after that", () => {
    const off = [goal(10, day(-2), null, { enabled: false }), goal(10, day(-20), day(-2))];
    expect(goalOn(off, TODAY)).toBeNull();
    expect(goalOn(off, day(-5))?.targetPercentage).toBe(10);
  });

  it("accepts 1 to 100, and 0 isn't a target", () => {
    expect([1, 10, "12.5", 100].map((v) => parseTargetPercentage(v).ok)).toEqual([true, true, true, true]);
    expect([0, 0.5, 101, "", null, "abc", NaN].map((v) => parseTargetPercentage(v).ok)).toEqual([false, false, false, false, false, false, false]);
  });

  it("works the planning budget out from the calorie goal", () => {
    expect(planningBudget(2000, 10)).toEqual({ dailyKcal: 200, weeklyKcal: 1400 });
    expect(planningBudgetText(2000, 10)).toBe("Approximately 200 kcal per day or 1,400 kcal per week.");
    expect(planningBudget(null, 10)).toBeNull();
  });
});

describe("trend, contributors and categories", () => {
  const withFoods = (date: string, foods: Array<[string, number]>, hour = 13): FoodQualityMeal => {
    const a = assessMeal({ foods: foods.map(([name, calories]) => ({ name, calories })), totalCalories: foods.reduce((s, f) => s + f[1], 0) });
    return { mealId: `f${++id}`, localDate: date, localHour: hour, totalKcal: a.totalCalories, quality: { totalKcal: a.totalCalories, discretionaryKcal: a.discretionaryCalories, unknownKcal: a.unknownCalories, upfKcal: a.upfCalories, novaUnknownKcal: a.novaUnknownCalories, alcoholKcal: a.alcoholCalories, components: a.components } };
  };

  it("gives a gap, not a zero, on a day with nothing logged", () => {
    const t = dailyTrend({ meals: [m(day(-2), 1000, 200), m(day(0), 1000, 0)], goals: [goal(10, day(-1))], from: day(-2), to: TODAY });
    expect(t.map((p) => p.percentage)).toEqual([20, null, 0]);
    expect(t.map((p) => p.rolling)).toEqual([20, 20, 10]);
    expect(t.map((p) => p.target)).toEqual([null, 10, 10]);
  });

  const meals = [
    withFoods(day(0), [["Chocolate brownie", 350], ["Rice", 300]]),
    withFoods(day(-1), [["Potato chips", 150], ["Dal", 200]]),
    withFoods(day(-2), [["Potato chips", 130]]),
    withFoods(day(-3), [["Bubble tea", 220]]),
  ];

  it("ranks foods by discretionary calories, the same food together", () => {
    const c = biggestContributors(meals, day(-6), TODAY);
    expect(c.map((x) => [x.name, x.discretionaryKcal, x.times])).toEqual([["Chocolate brownie", 350, 1], ["Potato chips", 280, 2], ["Bubble tea", 220, 1]]);
  });

  it("breaks them down by kind", () => {
    const c = categoryBreakdown(meals, day(-6), TODAY);
    expect(c.map((x) => [x.label, x.kcal])).toEqual([["Desserts and sweets", 350], ["Packaged snacks", 280], ["Sugary beverages", 220]]);
    expect(c.reduce((s, x) => s + x.share, 0)).toBeCloseTo(1);
  });

  describe("insights", () => {
    const ctx = { reader: "self" as const, name: null, avoids: [] as string[] };
    const run = (all: FoodQualityMeal[], context = ctx, goals = [goal(10, "2026-01-01")]) => {
      const weeks = [0, 1, 2].map((w) => summarizePeriod({ meals: all, goals, from: day(-6 - 7 * w), to: day(-7 * w) }));
      return { weeks, list: foodQualityInsights({ weeks, categories: categoryBreakdown(all, day(-6), TODAY), contributors: biggestContributors(all, day(-6), TODAY), meals: all, context }) };
    };
    const plain = (date: string) => withFoods(date, [["Dal and rice", 800]]);

    it("names the largest opportunity, from this person's own figures", () => {
      const { list } = run([0, -1, -2, -3].flatMap((d) => [plain(day(d)), withFoods(day(d), [["Coca-Cola", 200]])]));
      expect(list[0]).toMatchObject({ kind: "opportunity", text: "Sweetened drinks contributed 100% of your discretionary calories this week. Switching two of them to unsweetened drinks could help you move closer to your target." });
    });

    it("leaves out a swap the person can't eat", () => {
      const sweets = [0, -1, -2, -3].flatMap((d) => [plain(day(d)), withFoods(day(d), [["Gulab jamun", 300]])]);
      expect(run(sweets).list[0].text).toContain("fruit with plain yoghurt");
      expect(run(sweets, { ...ctx, avoids: ["lactose_intolerant"] }).list[0].text).not.toMatch(/yoghurt/i);
      expect(run(sweets, { ...ctx, avoids: ["vegan"] }).list[0].text).not.toMatch(/yoghurt/i);
    });

    it("says nothing from data that can't be trusted", () => {
      expect(run([plain(TODAY), withFoods(TODAY, [["Coca-Cola", 400]])]).list).toEqual([]);
      const open = [0, -1, -2, -3].map((d) => withFoods(day(d), [["Pizza", 300], ["Rice", 700]]));
      expect(run(open).list.map((i) => i.kind)).toEqual(["review"]);
    });

    it("reports a fall over three weeks, and steady weeks within target", () => {
      const at = (w: number, disc: number) => [0, -1, -2, -3].map((d) => m(day(d - 7 * w), 1000, disc));
      const falling = run([...at(0, 110), ...at(1, 130), ...at(2, 160)]).list.map((i) => i.text);
      expect(falling).toContain("Your discretionary calories decreased from 16% to 11% over the last three weeks.");
      const steady = run([...at(0, 50), ...at(1, 50), ...at(2, 50)]).list.map((i) => i.text);
      expect(steady).toEqual(["You're consistently within your target. Continue focusing on your protein and fibre goals."]);
    });

    it("never tells anyone to skip meals, exercise it off, eat more or use the budget up", () => {
      const all = ["Coca-Cola", "Gulab jamun", "Kurkure", "McDonald's burger", "Samosa", "Maggi", "Beer", "Sugar"].flatMap((food) => {
        const meals = [0, -1, -2, -3].flatMap((d) => [plain(day(d)), withFoods(day(d), [[food, 300]], 16)]);
        const { weeks, list } = run(meals);
        return [...list.map((i) => i.text), ...coachingOpportunities({ weeks, insights: list, mealsToReview: 2, name: "Asha" }), statusLine(weeks[0], ctx)];
      });
      expect(all.length).toBeGreaterThan(20);
      expect(all.join(" ")).not.toMatch(/skip|burn|work (it|this) off|exercise|eat more|use up|left to|cut out|eliminate|never|junk|unhealthy|cheat|guilt|\bbad\b/i);
    });
  });
});

it("compares weeks only when both can be compared", () => {
  const w = (meals: FoodQualityMeal[], offset: number) => summarizePeriod({ meals, goals: [goal(10, "2026-01-01")], from: day(-6 - offset), to: day(-offset) });
  const meals = [0, -1, -2].map((d) => m(day(d), 1000, 50)).concat([-7, -8, -9].map((d) => m(day(d), 1000, 150)));
  expect(weekOverWeek(w(meals, 0), w(meals, 7))).toEqual({ change: -10, direction: "improving" });
  expect(weekOverWeek(w(meals, 0), w(meals, 14))).toBeNull();
});
