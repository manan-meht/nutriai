// Food Quality: the shapes shared by the rules, the server, the web and the
// app. See docs/FOOD_QUALITY.md for what the feature does and why.

/** How processed a food is (NOVA). Null means not enough information. */
export type NovaGroup = 1 | 2 | 3 | 4;

/** The Tistra classification. Separate from NOVA on purpose: whey protein is
 * NOVA 4 and still doesn't count, and a homemade cake counts without being
 * NOVA 4. */
export type FoodQualityCategory =
  | "WHOLE_FOOD"
  | "TRADITIONAL_PREPARATION"
  | "FUNCTIONAL_PROCESSED"
  | "DISCRETIONARY"
  | "MIXED"
  | "UNKNOWN";

/** What kind of discretionary food it is, for the breakdown. */
export type DiscretionaryType =
  | "sugary_beverages"
  | "desserts_sweets"
  | "packaged_snacks"
  | "fast_food"
  | "fried_snacks"
  | "industrial_convenience"
  | "alcohol"
  | "other";

export type FoodQualityConfidence = "HIGH" | "MEDIUM" | "LOW";

/** Where a classification came from, most trusted last. */
export type ClassificationSource =
  | "NONE"
  | "AI"
  | "REFERENCE"
  | "SAVED_RULE"
  | "USER_CONFIRMED"
  | "USER_CORRECTED"
  | "COACH_CORRECTED";

export type PreparationContext = "homemade" | "restaurant" | "fast_food_chain" | "packaged" | "unknown";

/** What the food analysis model said about one item, after validation
 * (parseAiLabel). Evidence, never the final word: the calories, the totals
 * and the percentages are always worked out here. */
export interface AiFoodQualityLabel {
  novaGroup: NovaGroup | null;
  category: FoodQualityCategory | null;
  discretionaryType: DiscretionaryType | null;
  preparation: PreparationContext;
  brand: string | null;
  /** What the model based it on. */
  basis: "label" | "user_said" | "visible" | "guess";
  confidence: FoodQualityConfidence;
  /** Only for an item that mixes foods of different kinds. Calories are the
   * model's estimate and are rescaled to the item's own. */
  parts: Array<{
    name: string;
    calories: number;
    novaGroup: NovaGroup | null;
    category: FoodQualityCategory | null;
    discretionaryType: DiscretionaryType | null;
  }>;
}

/** One food in a meal, as the rules need it. */
export interface AssessableFood {
  name: string;
  calories: number;
  proteinG?: number | null;
  ai?: AiFoodQualityLabel | null;
}

/** One line of a meal's breakdown. Calories are whole numbers and add up to
 * the meal's total. */
export interface FoodQualityComponent {
  /** Stable within a meal: the food's key, plus the part's when it has one. */
  key: string;
  name: string;
  /** The logged item this belongs to, when it is one part of it. */
  partOf: string | null;
  calories: number;
  novaGroup: NovaGroup | null;
  category: FoodQualityCategory;
  discretionaryType: DiscretionaryType | null;
  /** Calories that count towards the budget. */
  discretionaryCalories: number;
  /** Calories that might count, and can't be settled yet. Never included in
   * discretionaryCalories. */
  unknownCalories: number;
  confidence: FoodQualityConfidence;
  source: ClassificationSource;
  reason: string;
}

export interface FoodQualityQuestionOption {
  id: string;
  label: string;
}

export interface FoodQualityQuestion {
  /** The ambiguity rule this settles (framework.ts). */
  id: string;
  /** The component it is about. */
  componentKey: string;
  foodName: string;
  text: string;
  options: FoodQualityQuestionOption[];
}

/** A whole meal, classified. This is what is stored, one per meal. */
export interface MealFoodQuality {
  frameworkVersion: string;
  classification: FoodQualityCategory;
  totalCalories: number;
  discretionaryCalories: number;
  unknownCalories: number;
  /** NOVA 4 calories, and the calories whose NOVA group isn't known. */
  upfCalories: number;
  novaUnknownCalories: number;
  alcoholCalories: number;
  confidence: FoodQualityConfidence;
  source: ClassificationSource;
  reason: string;
  components: FoodQualityComponent[];
  /** At most one, and only when the answer could matter. */
  question: FoodQualityQuestion | null;
}

/** A person's answer to a question about one of a meal's foods. */
export interface FoodQualityAnswer {
  questionId: string;
  componentKey: string;
  optionId: string;
}

/** A classification set by a person, for one component of one meal. */
export interface FoodQualityOverride {
  componentKey: string;
  category: Exclude<FoodQualityCategory, "UNKNOWN">;
  discretionaryType: DiscretionaryType | null;
  novaGroup: NovaGroup | null;
  /** For MIXED: how much of the food counts, 0 to 1. */
  discretionaryShare: number | null;
  by: "person" | "coach";
}

/** A confirmed food, remembered for one person only. */
export interface SavedFoodRule {
  id: string;
  foodKey: string;
  displayName: string;
  brand: string | null;
  variant: string | null;
  preparation: PreparationContext | null;
  country: string | null;
  category: Exclude<FoodQualityCategory, "UNKNOWN">;
  discretionaryType: DiscretionaryType | null;
  novaGroup: NovaGroup | null;
  discretionaryShare: number | null;
  by: "person" | "coach";
}
