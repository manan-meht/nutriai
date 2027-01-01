import type { DiscretionaryType, FoodQualityCategory } from "./types";

// Tistra Food Quality Framework: its version, its labels, and every number
// that can be tuned. The foods themselves are in reference-foods.ts and the
// ambiguous ones in ambiguities.ts. Nothing here or there depends on
// anyone's target, so the same food is always classified the same way.

export const FOOD_QUALITY_FRAMEWORK_NAME = "Tistra Food Quality Framework v1";

/**
 * Stored on every classified meal. Change it when a rule change would alter
 * results. Meals already classified keep their version and their numbers:
 * nothing recalculates them unless the meal itself is edited or someone runs
 * the backfill with --reclassify.
 */
export const FOOD_QUALITY_FRAMEWORK_VERSION = "1.0";

export const FOOD_QUALITY_CONFIG = {
  /** The target when someone switches the feature on without choosing. */
  defaultTargetPercentage: 10,
  minTargetPercentage: 1,
  maxTargetPercentage: 100,

  clarification: {
    /** Ask only if the answer could move the day by this many calories, or
     * by this share of the daily calorie goal, whichever is lower. */
    minKcal: 100,
    dailyGoalShare: 0.05,
    maxQuestionsPerMeal: 1,
    /** How many times the same answer must be given for the same food before
     * it is remembered and no longer asked about. */
    answersBeforeRemembering: 2,
    /** How long a WhatsApp reply can still answer a question. */
    replyWindowHours: 12,
  },

  whatsapp: {
    /** A meal reply mentions discretionary calories from this many up. */
    minKcalToMention: 50,
  },

  status: {
    /** Within this many percentage points of the target reads "At target". */
    atTargetTolerance: 0.1,
    /** Days with at least one meal before a period can be judged. */
    minLoggedDays: { today: 1, sevenDays: 3, thirtyDays: 8 },
    /** For any other period: this share of its days. */
    minLoggedDayShare: 0.3,
    /** Below this share of calories classified, the period can't be judged
     * rather than merely needing a look. */
    minClassifiedShare: 0.5,
  },

  insights: {
    /** Percentage points a 7-day figure must move to be called a change. */
    trendPoints: 2,
    /** A category must be at least this share of discretionary calories to
     * be the thing to work on. */
    categoryShare: 0.3,
    minCategoryOccurrences: 2,
    /** Share of discretionary calories in the afternoon to mention it. */
    afternoonShare: 0.5,
    afternoonHours: [15, 19] as const,
    minAfternoonOccurrences: 3,
  },

  /** The EU's wording for "high protein": protein gives at least 20% of a
   * food's energy (Regulation (EC) 1924/2006, Annex). Used as the reference
   * criterion for protein bars and similar when nothing better is known. */
  highProteinEnergyShare: 0.2,

  /** How much of a homemade pizza's calories processed meat toppings are
   * taken to be when only the name says so. From the framework's worked
   * example (150 of 850 kcal). */
  processedToppingShare: 0.18,
} as const;

/** The target presets, in the order shown. */
export const TARGET_PRESETS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 5, label: "More restrictive" },
  { value: 10, label: "Recommended starting point" },
  { value: 15, label: "Flexible" },
  { value: 20, label: "More flexible" },
];

export const CATEGORY_LABELS: Record<FoodQualityCategory, string> = {
  WHOLE_FOOD: "Whole food",
  TRADITIONAL_PREPARATION: "Traditional preparation",
  FUNCTIONAL_PROCESSED: "Nutritious processed food",
  DISCRETIONARY: "Discretionary",
  MIXED: "Partly discretionary",
  UNKNOWN: "Not classified yet",
};

/** In the order the breakdown lists them. */
export const DISCRETIONARY_TYPES: ReadonlyArray<{ id: DiscretionaryType; label: string }> = [
  { id: "sugary_beverages", label: "Sugary beverages" },
  { id: "desserts_sweets", label: "Desserts and sweets" },
  { id: "packaged_snacks", label: "Packaged snacks" },
  { id: "fast_food", label: "Fast food" },
  { id: "fried_snacks", label: "Fried snacks" },
  { id: "industrial_convenience", label: "Industrial convenience meals" },
  { id: "alcohol", label: "Alcohol" },
  { id: "other", label: "Other" },
];

export function discretionaryTypeLabel(type: DiscretionaryType | null): string {
  return DISCRETIONARY_TYPES.find((t) => t.id === type)?.label ?? "Other";
}

export const WHAT_COUNTS_TEXT =
  "Discretionary calories come from foods such as sweets, sugary drinks, packaged snacks and certain highly processed meals. " +
  "Some processed foods, such as whey protein and nutritious wholegrain bread, can still support your nutrition goals.";

export const WHAT_COUNTS_SEPARATE_TEXT =
  "This is separate from your overall calories, protein, fibre, saturated fat, sodium and other nutrition goals. " +
  "It's a coaching guide, not a medical limit, and there's no need to use the whole budget.";
