import { calculateFoodFoundationScore, calculateMinimallyProcessedScore, discretionaryShareOf, FOOD_FOUNDATION_WEIGHTS, FOOD_QUALITY_INTEGRATION, type FoodBalanceMealInput } from "@nutriai/health-scoring";
import { createServiceClient } from "@/lib/supabase/server";
import { discretionarySharesForScore } from "@/lib/food-balance/food-quality";

// Food Quality's place in the Food Balance Score: wired, and off.

jest.mock("@/lib/supabase/server", () => ({ createServiceClient: jest.fn() }));

const meal = (id: string, over: Partial<FoodBalanceMealInput> = {}): FoodBalanceMealInput => ({ id, loggedAt: "2026-12-01T08:00:00Z", mealType: "lunch", processingLevel: "minimally_processed", processingConfidence: 0.6, ...over });

describe("Food Quality in the Food Balance Score", () => {
  it("is off, and reads nothing", async () => {
    expect(FOOD_QUALITY_INTEGRATION).toBe("off");
    expect((await discretionarySharesForScore(["a", "b"])).size).toBe(0);
    expect(createServiceClient).not.toHaveBeenCalled();
  });

  it("leaves today's score alone, even if a share is passed", () => {
    const meals = [meal("a"), meal("b", { processingLevel: "ultra_processed" }), meal("c", { processingLevel: "unknown" }), meal("d")];
    const withShares = meals.map((m) => ({ ...m, discretionaryShare: 1 }));
    expect(calculateMinimallyProcessedScore(withShares)).toEqual(calculateMinimallyProcessedScore(meals));
    expect(calculateFoodFoundationScore(withShares)).toEqual(calculateFoodFoundationScore(meals));
    expect(calculateMinimallyProcessedScore(meals).score).toBeCloseTo(50);
  });

  describe("replace_processing", () => {
    it("counts a food once: the share stands in for the ultra-processed flag", () => {
      const flagged = [meal("a", { processingLevel: "ultra_processed" }), meal("b")];
      const both = [{ ...flagged[0], discretionaryShare: 1 }, { ...flagged[1], discretionaryShare: 0 }];
      // Half the food either way, so the same score as the flag alone gives.
      expect(calculateMinimallyProcessedScore(both, "replace_processing").score).toBe(calculateMinimallyProcessedScore(flagged).score);
    });
    it("gives a meal credit for the part that isn't discretionary", () => {
      const meals = [meal("a", { processingLevel: "ultra_processed", discretionaryShare: 0.2 }), meal("b", { discretionaryShare: 0 })];
      expect(calculateMinimallyProcessedScore(meals, "replace_processing").score).toBeCloseTo(85);
    });
    it("falls back to the flag for meals that aren't classified", () => {
      const meals = [meal("a", { processingLevel: "ultra_processed" }), meal("b"), meal("c", { processingLevel: "unknown" })];
      expect(calculateMinimallyProcessedScore(meals, "replace_processing").score).toBeCloseTo(calculateMinimallyProcessedScore(meals).score!);
      expect(calculateMinimallyProcessedScore([meal("c", { processingLevel: "unknown" })], "replace_processing")).toEqual({ score: null, confidence: 0 });
    });
    it("adds no component and changes no weight", () => {
      expect(Object.values(FOOD_FOUNDATION_WEIGHTS).reduce((a, b) => a + b, 0)).toBeCloseTo(1);
      expect(Object.keys(FOOD_FOUNDATION_WEIGHTS)).toHaveLength(5);
    });
  });

  it("only uses a share when enough of the meal is classified", () => {
    expect(discretionaryShareOf({ totalKcal: 500, discretionaryKcal: 100, unknownKcal: 0 })).toBeCloseTo(0.2);
    expect(discretionaryShareOf({ totalKcal: 500, discretionaryKcal: 100, unknownKcal: 100 })).toBeCloseTo(0.25);
    expect(discretionaryShareOf({ totalKcal: 500, discretionaryKcal: 100, unknownKcal: 200 })).toBeUndefined();
    expect(discretionaryShareOf({ totalKcal: 0, discretionaryKcal: 0, unknownKcal: 0 })).toBeUndefined();
  });
});
