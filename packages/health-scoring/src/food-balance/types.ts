export type NutritionGoal =
  | "reduce_weight"
  | "reduce_body_fat"
  | "gain_muscle"
  | "body_recomposition"
  | "maintain_weight"
  | "improve_nutrition"
  | "healthy_aging";

export type ActivityLevel =
  | "mostly_sitting"
  | "lightly_active"
  | "moderately_active"
  | "very_active"
  | "unknown";

export type ProcessingLevel = "minimally_processed" | "processed" | "ultra_processed" | "unknown";

export type MealPreparationSource = "home_prepared" | "restaurant_prepared" | "packaged_ready_to_eat" | "unknown";

export type DiversityFoodGroup =
  | "vegetables"
  | "fruits"
  | "legumes"
  | "whole_grains_or_high_fibre_starches"
  | "nuts_and_seeds"
  | "protein_sources";

export type ResistanceTrainingStatus = "regularly" | "sometimes" | "not_currently" | "unknown";

// ---------------------------------------------------------------------
// Behavioural activity-profile questions — replace the old subjective
// "activity level" (ActivityLevel above) and "resistance training"
// (ResistanceTrainingStatus above) onboarding questions with observable-
// behaviour ones. See derive-activity-level.ts for the derivation
// function that turns these into ActivityLevel for the calculations
// above, which are otherwise unchanged.
// ---------------------------------------------------------------------

/** "What does a typical day look like?" — observable daily movement,
 * deliberately not asking the user to self-judge "how active" they are. */
export type DailyMovementLevel =
  | "mostly_seated"
  | "mixed_light_movement"
  | "moving_several_hours"
  | "physically_demanding"
  | "not_sure";

/** "In a typical week, how much activity makes you breathe faster?" —
 * minutes of activity where talking is possible but singing isn't (the
 * plain-language equivalent of "moderate-or-vigorous intensity" without
 * ever using that phrase in the UI). */
export type WeeklyModerateActivity = "under_30" | "30_to_89" | "90_to_149" | "150_to_299" | "300_plus" | "not_sure";

/** "How many days a week do you do strength-building exercises?" —
 * replaces the old, poorly-understood "resistance training" question.
 * Only weights/bands/challenging bodyweight work count; ordinary yoga or
 * daily activity does not (see the onboarding helper text). */
export type StrengthExerciseFrequency = "zero_days" | "less_than_weekly" | "one_day" | "two_days" | "three_plus_days" | "not_sure";

/** The internal category calorie/macro/recommendation logic already
 * expects (see energy.ts's ACTIVITY_MULTIPLIERS) — never shown to the
 * user directly; always derived from DailyMovementLevel +
 * WeeklyModerateActivity via deriveActivityLevel (derive-activity-level.ts).
 * Kept as its own type (rather than reusing ActivityLevel's
 * "mostly_sitting" literal) since this is the user-facing/DB-facing
 * naming going forward — see mapDerivedToLegacyActivityLevel for the
 * trivial rename into ActivityLevel. */
export type DerivedActivityLevel = "not_active" | "lightly_active" | "moderately_active" | "very_active";

/** Coverage categories for Healthy Aging's Nutrient-Dense Food Coverage
 * component — presence-based, never a claim of measured micronutrient
 * adequacy (see food-foundation.ts's calculateHealthyAgingCoverage). */
export type HealthyAgingCoverageGroup =
  | "calcium_rich_or_fortified_foods"
  | "b12_containing_or_fortified_foods"
  | "legumes_or_soy"
  | "vegetables_including_leafy_vegetables"
  | "fruit"
  | "whole_grains_or_high_fibre_starches"
  | "nuts_and_seeds";

export type MetabolicEquationSex = "male" | "female";

export type PreferredUnits = "metric" | "imperial";

/** One classified meal as scoring input — deliberately a superset of what
 * meal-classification/human-correction output already provides (see
 * @nutriai/dashboard-core's ClassifiedMeal) plus the additional structured
 * fields this feature needs (fibre, processing level, prep source, fruit/veg
 * servings, whole-food names, food groups, confidence). Callers are
 * responsible for mapping their DB rows into this shape — this package never
 * touches a database. */
export interface FoodBalanceMealInput {
  id: string;
  loggedAt: string;
  mealType: string;
  isDeleted?: boolean;
  isDuplicate?: boolean;
  isUserConfirmed?: boolean;
  /** 0-1. Below the acceptable-confidence threshold, a meal is excluded from
   * eligibility and from any calculation that needs it, per the AI-confidence
   * gating described in the spec. */
  aiConfidence?: number;
  isUserCorrected?: boolean;
  calories?: number;
  proteinG?: number;
  carbsG?: number;
  fatG?: number;
  fibreG?: number;
  fruitServings?: number;
  vegetableServings?: number;
  processingLevel?: ProcessingLevel;
  /** 0-1 confidence in the processingLevel classification. */
  processingConfidence?: number;
  preparationSource?: MealPreparationSource;
  preparationConfidence?: number;
  /** Distinct whole/minimally-processed food names present in this meal,
   * already synonym-normalized by the caller (e.g. "chana"/"garbanzo beans"
   * both become "chickpeas") — this package does not do NLP normalization. */
  wholeFoods?: string[];
  foodGroups?: DiversityFoodGroup[];
  /** Healthy Aging's coverage categories present in this meal — a separate
   * (coarser, nutrient-oriented) tagging from foodGroups above, which is
   * used by the general Food Foundation's diversity component. Unknown/
   * omitted rather than guessed when the classification pipeline hasn't
   * tagged a meal for these categories. */
  healthyAgingCoverageGroups?: HealthyAgingCoverageGroup[];
  /** True when this meal is high-confidence processed meat, an
   * excessively salty packaged food, deep-fried, or a nutritionally
   * limited ultra-processed food — used only for the Healthy-Aging Food
   * Pattern's small "repeated exposure" reduction, never the general Food
   * Foundation (which already scores overall processing level). */
  isHealthyAgingPatternConcern?: boolean;
  /** 0-1: the share of this meal's calories Food Quality counts as
   * discretionary (discretionaryShareOf). Only read when
   * FOOD_QUALITY_INTEGRATION is on; never fill it in otherwise. */
  discretionaryShare?: number;
}

export interface FoodBalanceWeightEntry {
  weightKg: number;
  measuredAt: string;
}

export interface FoodBalanceUserProfile {
  /** One or more simultaneous goals (see energy.ts/targets.ts/
   * goal-alignment.ts for how multiple goals are blended into a single
   * energy/protein target and component-weight set — never a single
   * "primary" goal winner-takes-all). Always non-empty in practice;
   * callers without an explicit goal yet should pass ["improve_nutrition"]
   * (the same default the DB/adapters use for a contact with no goal set). */
  goals: NutritionGoal[];
  dateOfBirth?: string;
  age?: number;
  heightCm?: number;
  currentWeightKg?: number;
  metabolicEquationSex?: MetabolicEquationSex;
  /** Always populated from deriveActivityLevel (see derive-activity-level.ts)
   * — never a direct subjective user pick anymore. Callers on the new
   * behavioural-questions onboarding flow should pass
   * mapDerivedToLegacyActivityLevel(derivedActivityLevel) here. */
  activityLevel?: ActivityLevel;
  targetWeightKg?: number;
  /** Legacy resistance-training status — still accepted for any caller not
   * yet passing strengthExerciseFrequency below, but new code should
   * prefer that field, which goal-alignment.ts checks first when present. */
  resistanceTraining?: ResistanceTrainingStatus;
  /** Replaces resistanceTraining for the "strength-building exercises"
   * question (see derive-activity-level.ts's doc comment on why
   * "resistance training" was replaced) — the number of days/week someone
   * does challenging strength work. Takes priority over `resistanceTraining`
   * in goal-alignment.ts's needsResistanceTrainingNote when present. */
  strengthExerciseFrequency?: StrengthExerciseFrequency;
  preferredUnits?: PreferredUnits;
}

export interface ComponentScore {
  score: number | null;
  weight: number;
  label: string;
  confidence: number;
}

export interface FoodBalanceComponentScores {
  foodFoundation: {
    macroAndFibreBalance: ComponentScore;
    minimallyProcessedFoodBalance: ComponentScore;
    fruitAndVegetableIntake: ComponentScore;
    foodDiversity: ComponentScore;
    homePreparedMealShare: ComponentScore;
  };
  goalAlignment: Partial<{
    energyAlignment: ComponentScore;
    proteinAdequacy: ComponentScore;
    fibreAndMealVolume: ComponentScore;
    fibreAdequacy: ComponentScore;
    intakeConsistency: ComponentScore;
    carbohydrateSupport: ComponentScore;
    proteinDistribution: ComponentScore;
    // Healthy Aging only — energyAlignment/proteinAdequacy/
    // proteinDistribution above are reused (same keys, goal-specific
    // weights/targets), these two are Healthy-Aging-specific:
    nutrientDenseFoodCoverage: ComponentScore;
    healthyAgingFoodPattern: ComponentScore;
  }>;
}

/** Convenience alias matching the spec's suggested shape — components live
 * in FoodBalanceComponentScores["goalAlignment"] above (same object other
 * goals use), this just documents which keys apply to healthy_aging. */
export type HealthyAgingComponentScores = {
  energyAdequacy: ComponentScore | null;
  proteinAdequacy: ComponentScore | null;
  proteinDistribution: ComponentScore | null;
  nutrientDenseFoodCoverage: ComponentScore | null;
  healthyAgingFoodPattern: ComponentScore | null;
};

export interface FoodBalanceDataCoverage {
  eligibleMealCount: number;
  requiredMealCount: number;
  distinctLoggingDays: number;
  requiredLoggingDays: number;
  recentEligibleMealCount: number;
}

export type FoodBalanceStatus =
  | "collecting_data"
  | "refreshing_data"
  | "foundation_only"
  | "partially_personalized"
  | "fully_personalized";

export type RecommendationCategory =
  | "protein"
  | "fibre"
  | "fruit"
  | "vegetables"
  | "diversity"
  | "processing"
  | "home_preparation"
  | "energy"
  | "protein_distribution"
  | "carbohydrate_support"
  | "consistency";

export interface FoodBalanceRecommendation {
  id: string;
  category: RecommendationCategory;
  title: string;
  description: string;
  reason: string;
  priority: number;
  confidence: number;
  estimatedScoreImpact?: number;
  /** One small, concrete next step — added by the app layer's Food
   * Profile personalization (src/lib/food-balance/personalize.ts), which
   * has no place in this package since it depends on app-specific
   * per-person data this pure scoring package deliberately never touches.
   * Undefined for a recommendation that hasn't been personalized. */
  action?: string;
  /** General-wellness "why this helps" framing — same personalization
   * source as `action`, and same reason it's optional/app-layer-only. */
  whyThisHelps?: string;
  /** FOOD_LIBRARY item ids actually shown in this recommendation's copy
   * (src/lib/food-balance/food-library.ts) — lets the feedback loop
   * ("I don't like this food", "not available where I live") target the
   * specific foods that were suggested, not just the recommendation as a
   * whole. Same app-layer-only caveat as action/whyThisHelps. */
  exampleFoodIds?: string[];
}

export interface EnergyTargetRange {
  lowerKcal: number;
  upperKcal: number;
  midpointKcal: number;
  /** True only when this range came from a known activity level; false for
   * the broad unknown-activity maintenance range. */
  isActivityBased: boolean;
}

export interface FoodBalanceConfidenceResult {
  value: number;
  label: "high" | "moderate" | "still_learning";
  componentConfidence: Record<string, number>;
}

export interface FoodBalanceScoreResult {
  score: number | null;
  rawScore: number | null;
  status: FoodBalanceStatus;
  scoringVersion: string;
  foodFoundationScore: number | null;
  goalAlignmentScore: number | null;
  componentScores: FoodBalanceComponentScores | null;
  recommendations: FoodBalanceRecommendation[];
  confidence: number;
  dataCoverage: FoodBalanceDataCoverage;
  missingGoalAlignmentInputs: string[];
  calculatedAt: string | null;
}
