// Food Quality must not change what the meal analyzer is sent for anyone who
// doesn't have it on. When it is on, the only difference is the extra section,
// and the extra labels never touch the nutrition figures or stop a meal from
// being logged. Companion to nutrients-analyzer-prompt.test.ts, which checks
// the base prompt byte for byte.

const captured: string[] = [];
let foods: Array<Record<string, unknown>> = [];
const DAL = { name: "Dal", quantity: "1 katori", calories_min: 150, calories_max: 200, protein_min: 8, protein_max: 10, carbs_min: 20, carbs_max: 25, fat_min: 3, fat_max: 5, fiber_min: 4, fiber_max: 6 };
jest.mock("@google/generative-ai", () => ({
  GoogleGenerativeAI: jest.fn().mockImplementation(() => ({
    getGenerativeModel: () => ({
      generateContent: async (parts: Array<{ text?: string }>) => {
        captured.push(parts.map((p) => p.text ?? "").join(""));
        return {
          response: {
            text: () =>
              JSON.stringify({
                foods,
                meal_type: "lunch",
                total_calories_min: 150, total_calories_max: 200, total_protein_min: 8, total_protein_max: 10, total_carbs_min: 20, total_carbs_max: 25,
                total_fat_min: 3, total_fat_max: 5, total_fiber_min: 4, total_fiber_max: 6,
                summary: "Dal", confidence: "high", is_zero_calorie_item: false,
              }),
          },
        };
      },
    }),
  })),
}));

import { parseAiLabel } from "@nutriai/dashboard-core";

import { analyzeFood, FOOD_QUALITY_PROMPT_SECTION } from "@/lib/ai/food-analyzer";

const INPUT = { text: "dal and rice", timezone: "Asia/Kolkata" };

describe("the analyzer with Food Quality", () => {
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "queueMicrotask"] });
    captured.length = 0;
    foods = [DAL];
  });
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it("adds its section only when asked, in the one call already being made", async () => {
    await analyzeFood(INPUT);
    await analyzeFood({ ...INPUT, foodQualityFields: false });
    await analyzeFood({ ...INPUT, foodQualityFields: true });
    const [plain, off, on] = captured;
    expect(captured).toHaveLength(3);
    expect(off).toBe(plain);
    expect(on).not.toBe(plain);
    expect(on.replace(FOOD_QUALITY_PROMPT_SECTION, "")).toBe(plain);
  });

  it("asks for labels, never for sums", () => {
    expect(FOOD_QUALITY_PROMPT_SECTION).not.toMatch(/percentage|discretionary_calories|total_calories/);
    expect(FOOD_QUALITY_PROMPT_SECTION).toMatch(/Do not invent ingredient lists/);
  });

  it("keeps the label with the food, and the nutrition as it was", async () => {
    const plain = await analyzeFood(INPUT);
    foods = [{ ...DAL, food_quality: { nova_group: 3, category: "TRADITIONAL_PREPARATION", preparation: "homemade", basis: "visible", confidence: "high" } }];
    const labelled = await analyzeFood({ ...INPUT, foodQualityFields: true });
    expect(parseAiLabel(labelled.foods[0].food_quality)).toMatchObject({ novaGroup: 3, category: "TRADITIONAL_PREPARATION", confidence: "HIGH" });
    expect({ ...labelled, foods: labelled.foods.map((f) => ({ ...f, food_quality: undefined })) }).toEqual({ ...plain, foods: plain.foods.map((f) => ({ ...f, food_quality: undefined })) });
  });

  it("logs the meal whatever comes back in the label", async () => {
    for (const food_quality of ["nonsense", 7, [], { nova_group: 9, category: "JUNK", parts: "lots" }, null]) {
      foods = [{ ...DAL, food_quality }];
      const result = await analyzeFood({ ...INPUT, foodQualityFields: true });
      expect(result.foods[0].name).toBe("Dal");
      const label = parseAiLabel(result.foods[0].food_quality);
      expect(label === null || (label.category === null && label.novaGroup === null && label.parts.length === 0)).toBe(true);
    }
  });
});
