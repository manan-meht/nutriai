/** @jest-environment node */
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { addDays, arrangeClients, chartMax, coverageText, percentageRange, summarizePeriod, targetBar, targetOwnershipText, type FoodQualityClientRow, type FoodQualityGoalEntry, type FoodQualityMeal, type FoodQualityView } from "@nutriai/dashboard-core";

jest.mock("next/navigation", () => ({ useRouter: () => ({ refresh: jest.fn(), push: jest.fn() }) }));
jest.mock("@/app/actions/food-quality", () => ({ foodQualityAction: jest.fn(), foodQualityCoachAction: jest.fn() }));

// The test compiler turns JSX into React.createElement; the app's own doesn't
// need React in scope.
(globalThis as unknown as { React: typeof React }).React = React;

import { CoachOverview } from "@/components/food-quality/CoachOverview";
import { FoodQualityDetail } from "@/components/food-quality/FoodQualityDetail";
import { FoodQualitySection } from "@/components/food-quality/FoodQualitySection";

// What the web screens say, and to whom. The figures behind them are covered
// in food-quality-calculate.test.ts.

const TODAY = "2026-11-20";
const goal = (over: Partial<FoodQualityGoalEntry> = {}): FoodQualityGoalEntry => ({ id: "g1", targetPercentage: 10, enabled: true, clientCanEdit: false, setByText: "you", from: "2026-11-01", to: null, changedAt: "2026-11-01T00:00:00Z", ...over });

function meals(discretionary: number, unknown = 0): FoodQualityMeal[] {
  return Array.from({ length: 7 }, (_, i) => ({
    mealId: `m${i}`,
    localDate: addDays(TODAY, -i),
    localHour: 13,
    totalKcal: 2000,
    quality: { totalKcal: 2000, discretionaryKcal: discretionary, unknownKcal: unknown, upfKcal: 0, novaUnknownKcal: 0, alcoholKcal: 0, components: [] },
  }));
}

function view(over: Partial<FoodQualityView> = {}, kcal: [number, number?] = [140]): FoodQualityView {
  const engine = meals(...kcal);
  const goals = [{ id: "g1", targetPercentage: 10, enabled: true, setBy: "self" as const, setByName: null, clientCanEdit: false, effectiveFrom: "2026-11-01", effectiveTo: null, origin: "individual" as const, createdAt: "2026-11-01T00:00:00Z" }];
  const period = (days: number) => summarizePeriod({ meals: engine, goals, from: addDays(TODAY, -(days - 1)), to: TODAY });
  return {
    state: "on",
    reader: "self",
    role: "self",
    name: null,
    isCoachClient: false,
    permissions: { setTarget: true, enable: true, lock: false, correct: true, review: false },
    goal: goal(),
    dailyCalorieGoal: 2000,
    timezone: "Asia/Kolkata",
    today: TODAY,
    data: {
      todayPeriod: period(1),
      sevenDays: period(7),
      previousSevenDays: period(7),
      thirtyDays: period(30),
      trend: [{ date: TODAY, percentage: 7, rolling: 7, target: 10, incomplete: false }],
      contributors: { sevenDays: [], thirtyDays: [] },
      categories: { sevenDays: [], thirtyDays: [] },
      insights: [],
      meals: {},
      toReview: [],
      corrections: [],
      savedFoods: [],
      frequentFoods: [],
      opportunities: [],
    },
    goalHistory: [goal()],
    ...over,
  };
}

const target = { surface: "account" as const, contactId: "c1" };
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
const card = (v: FoodQualityView) => text(renderToStaticMarkup(React.createElement(FoodQualitySection, { view: v, target })));
const detail = (v: FoodQualityView) => text(renderToStaticMarkup(React.createElement(FoodQualityDetail, { view: v, target, onClose: () => {} })));

describe("the card", () => {
  it("gives the percentage, the target, both totals and the status", () => {
    const shown = card(view());
    expect(shown).toContain("7% discretionary calories");
    expect(shown).toContain("Target: Stay under 10%");
    expect(shown).toContain("980 kcal discretionary of 14,000 kcal in total");
    expect(shown).toContain("Within target");
    expect(shown).toContain("You're within your target.");
  });

  it("shows a range and how much is classified while foods are unsettled", () => {
    const shown = card(view({}, [140, 200]));
    expect(shown).toContain("7% to 17% discretionary calories");
    expect(shown).toContain("Needs review");
    expect(shown).toContain("90% of calories classified.");
  });

  it("offers to set it up only to someone who may", () => {
    const off = { state: "off" as const, data: null, goal: null, goalHistory: [] };
    expect(card(view(off))).toContain("Set a target");
    expect(card(view({ ...off, permissions: { setTarget: false, enable: false, lock: false, correct: false, review: false } }))).toBe("");
  });

  it("never uses a judging word, or tells anyone to use up the budget", () => {
    for (const v of [view(), view({}, [600]), view({}, [140, 200])]) {
      expect(card(v) + detail(v)).not.toMatch(/\b(junk|unhealthy|cheat|guilt|bad food|remaining|left to (eat|spend)|failed|failure)\b/i);
    }
  });
});

describe("the detail view", () => {
  it("separates the planning budget from what was eaten", () => {
    const shown = detail(view());
    expect(shown).toContain("Daily planning budget Up to 200 kcal");
    expect(shown).toContain("Weekly planning budget Up to 1,400 kcal");
    expect(shown).toContain("there's no need to use the whole budget");
    expect(shown).toContain("What counts?");
  });

  it("shows a client a locked target without a way to change it", () => {
    const shown = detail(
      view({ role: "person", isCoachClient: true, goal: goal({ setByText: "your coach, Ravi" }), permissions: { setTarget: false, enable: false, lock: false, correct: true, review: false } })
    );
    expect(shown).toContain("Set by your coach, Ravi. Ask your coach if you'd like it changed.");
    expect(shown).not.toMatch(/Under 10%.*\bChange\b/);
    expect(shown).not.toContain("For your next check-in");
  });

  it("gives a coach the week, what to raise, and who can change the target", () => {
    const base = view({ reader: "supporter", role: "coach", name: "Asha", isCoachClient: true, permissions: { setTarget: true, enable: true, lock: true, correct: true, review: true } });
    const shown = detail({ ...base, data: { ...base.data!, opportunities: ["Ask about weekends."], frequentFoods: [{ name: "Biscuits", times: 5 }] } });
    expect(shown).toContain("Asha's Food Quality");
    expect(shown).toContain("Ask about weekends.");
    expect(shown).toContain("Biscuits (5)");
    expect(shown).toContain("Set by you. Asha can't change it.");
  });
});

describe("how the figures are drawn", () => {
  const p = (percentage: number, targetPercentage: number | null, maxPercentage = percentage) => targetBar({ percentage, maxPercentage, targetPercentage });

  it("keeps the target inside the bar, so it isn't something to fill", () => {
    for (const t of [1, 5, 10, 15, 20, 40, 60]) expect(p(2, t).target).toBeLessThan(70);
    expect(p(2, 100).target).toBe(100);
  });

  it("splits what's within the target from what's beyond it", () => {
    const bar = p(15, 10, 18);
    expect(bar.scale).toBe(20);
    expect([bar.within, bar.beyond, bar.unsettled]).toEqual([50, 25, 15]);
    expect(p(7, 10).beyond).toBe(0);
    const over = p(90, 10, 100);
    expect(over.within + over.beyond + over.unsettled).toBeLessThanOrEqual(100);
  });

  it("fits the chart to what's in it", () => {
    expect(chartMax([{ date: TODAY, percentage: 18, rolling: 9, target: 10, incomplete: false }])).toBe(20);
    expect(chartMax([])).toBe(10);
  });

  it("says nothing about coverage when nothing is missing", () => {
    expect(coverageText(view().data!.sevenDays)).toBeNull();
    expect(percentageRange(view().data!.sevenDays)).toBe("7%");
  });

  it("names whoever set the target", () => {
    expect(targetOwnershipText(view())).toBe("Set by you.");
    expect(targetOwnershipText(view({ goal: null }))).toBeNull();
  });
});

describe("the coach's table", () => {
  const row = (over: Partial<FoodQualityClientRow>): FoodQualityClientRow => ({
    clientId: over.name ?? "x", name: "x", enabled: true, targetPercentage: 10, clientCanEdit: false, setByText: "you", individuallySet: false,
    sevenDays: { percentage: 7.2, maxPercentage: 7.2, difference: -2.8 }, thirtyDays: { percentage: 8.1 }, status: "within_target", trend: null, classifiedShare: 1, mealsToReview: 0, sharingPaused: false, ...over,
  });
  const clients = [
    row({ name: "Asha" }),
    row({ name: "Bharat", targetPercentage: 15, sevenDays: { percentage: 18.4, maxPercentage: 18.4, difference: 3.4 }, thirtyDays: { percentage: 16.2 }, status: "above_target", mealsToReview: 2 }),
    row({ name: "Dev", enabled: false, targetPercentage: null, sevenDays: null, thirtyDays: null, status: null, classifiedShare: null }),
  ];

  it("lists each client's target, both periods and status, furthest above first", () => {
    const shown = text(renderToStaticMarkup(React.createElement(CoachOverview, { overview: { clients, coachDefault: { targetPercentage: 10, enabled: true, clientCanEdit: false } } })));
    expect(shown).toContain("New clients start with a target under 10%.");
    expect(shown.indexOf("Bharat")).toBeLessThan(shown.indexOf("Asha"));
    expect(shown).toMatch(/Bharat .*15% 18\.4% 16\.2% Above target 2 to review/);
    expect(shown).toContain("Not set up");
  });

  it("narrows to the clients with foods to review", () => {
    expect(arrangeClients(clients, "to_review").map((c) => c.name)).toEqual(["Bharat"]);
  });
});
