import { classifyMeal, applyHumanCorrection, type ClassifiedMeal } from "@nutriai/dashboard-core";
import {
  calculateMacroTargets,
  type FoodBalanceMealInput,
  type FoodBalanceUserProfile,
  type ProcessingLevel,
  type MealPreparationSource,
  type DiversityFoodGroup,
  type MacroTargets,
  type MacroTargetValue,
  type DerivedActivityLevel,
  mapDerivedToLegacyActivityLevel,
} from "@nutriai/health-scoring";

// Mirrors src/lib/food-balance/adapter.ts in the main web app — duplicated
// here rather than factored into a shared package, matching this app's
// existing pattern of small local duplicates (e.g. normalizePhone in
// lib/adults.ts/lib/gym.ts) instead of adding a new cross-package
// dependency graph under time pressure. Keep the two in sync manually if
// the scoring adapter logic changes.

function midpoint(min: number, max: number): number {
  return (min + max) / 2;
}

function approximateServings(status: ClassifiedMeal["vegetableFiberStatus"]): number {
  if (status === "present") return 1.5;
  if (status === "partial") return 0.75;
  return 0;
}

function processingLevelFrom(classified: ClassifiedMeal): ProcessingLevel {
  if (classified.ultraProcessedLikelihood === "high") return "ultra_processed";
  if (classified.ultraProcessedLikelihood === "medium") return "processed";
  if (classified.ultraProcessedLikelihood === "low") return "minimally_processed";
  return "unknown";
}

function preparationSourceFrom(classified: ClassifiedMeal): MealPreparationSource {
  if (classified.homeCookedLikelihood === "high") return "home_prepared";
  if (classified.homeCookedLikelihood === "low") return "restaurant_prepared";
  return "unknown";
}

function foodGroupsFrom(classified: ClassifiedMeal): DiversityFoodGroup[] {
  const groups: DiversityFoodGroup[] = [];
  if (classified.proteinAnchorStatus !== "missing") groups.push("protein_sources");
  if (classified.vegetableFiberStatus !== "missing") groups.push("vegetables");
  return groups;
}

interface MealLogLike {
  id: string;
  loggedAt: string;
  mealType: string;
  foods: any[];
  aiSummary?: string;
  humanCorrection?: any;
  totalCaloriesMin: number;
  totalCaloriesMax: number;
  totalProteinMin: number;
  totalProteinMax: number;
  totalCarbsMin: number;
  totalCarbsMax: number;
  totalFatMin: number;
  totalFatMax: number;
  totalFiberMin: number;
  totalFiberMax: number;
}

export function mapMealLogToFoodBalanceInput(meal: MealLogLike, discretionaryShare?: number): FoodBalanceMealInput {
  const classified = applyHumanCorrection(
    classifyMeal({ id: meal.id, loggedAt: meal.loggedAt, mealType: meal.mealType, foods: meal.foods, aiSummary: meal.aiSummary }),
    meal.humanCorrection
  );

  return {
    id: meal.id,
    loggedAt: meal.loggedAt,
    mealType: meal.mealType,
    isUserConfirmed: true,
    isUserCorrected: Boolean(meal.humanCorrection),
    calories: midpoint(meal.totalCaloriesMin, meal.totalCaloriesMax),
    proteinG: midpoint(meal.totalProteinMin, meal.totalProteinMax),
    carbsG: midpoint(meal.totalCarbsMin, meal.totalCarbsMax),
    fatG: midpoint(meal.totalFatMin, meal.totalFatMax),
    fibreG: midpoint(meal.totalFiberMin, meal.totalFiberMax),
    fruitServings: approximateServings(classified.vegetableFiberStatus) / 2,
    vegetableServings: approximateServings(classified.vegetableFiberStatus),
    processingLevel: processingLevelFrom(classified),
    processingConfidence: 0.6,
    preparationSource: preparationSourceFrom(classified),
    preparationConfidence: 0.6,
    wholeFoods: meal.foods.map((f: any) => f.name?.toLowerCase().trim()).filter(Boolean),
    foodGroups: foodGroupsFrom(classified),
    ...(discretionaryShare == null ? {} : { discretionaryShare }),
  };
}

interface RawFoodBalanceProfileRow {
  date_of_birth?: string | null;
  age?: number | null;
  weight_kg?: number | null;
  height_cm?: number | null;
  gender?: string | null;
  activity_level?: string | null;
  resistance_training_status?: string | null;
  derived_activity_level?: string | null;
  strength_exercise_frequency?: string | null;
  preferred_units?: string | null;
  nutrition_goals?: string[] | null;
  target_weight_kg?: number | null;
}

/** Mirrors the main web app's resolveMacroTargets (src/lib/food-balance/
 * adapter.ts) — same "recommended is always computed live, active is
 * recommended with any user_custom overrides layered on" split. */
function toCustomMacroTargetValue(
  raw: { min: number | null; target: number; max: number | null } | undefined,
  unit: MacroTargetValue["unit"]
): MacroTargetValue | undefined {
  if (!raw) return undefined;
  return { min: raw.min, target: raw.target, max: raw.max, unit, source: "user_custom" };
}

export function resolveMacroTargets(
  profile: FoodBalanceUserProfile,
  customMacroTargets: Partial<Record<"calories" | "protein" | "carbs" | "fat" | "fiber", { min: number | null; target: number; max: number | null }>> | undefined
): { recommendedMacroTargets: MacroTargets; activeMacroTargets: MacroTargets } {
  const recommendedMacroTargets = calculateMacroTargets(profile);
  const activeMacroTargets: MacroTargets = {
    ...recommendedMacroTargets,
    calories: toCustomMacroTargetValue(customMacroTargets?.calories, "kcal") ?? recommendedMacroTargets.calories,
    protein: toCustomMacroTargetValue(customMacroTargets?.protein, "g") ?? recommendedMacroTargets.protein,
    carbs: toCustomMacroTargetValue(customMacroTargets?.carbs, "g") ?? recommendedMacroTargets.carbs,
    fat: toCustomMacroTargetValue(customMacroTargets?.fat, "g") ?? recommendedMacroTargets.fat,
    fiber: toCustomMacroTargetValue(customMacroTargets?.fiber, "g") ?? recommendedMacroTargets.fiber,
  };
  return { recommendedMacroTargets, activeMacroTargets };
}

function metabolicSexFromGender(gender?: string | null): FoodBalanceUserProfile["metabolicEquationSex"] {
  // Mirrors the main web app's src/lib/food-balance/adapter.ts — no
  // separate "sex for metabolic estimate" question anymore, gender is
  // used directly for the BMR equation.
  return gender === "male" || gender === "female" ? gender : undefined;
}

export function mapRowToFoodBalanceProfile(row: RawFoodBalanceProfileRow): FoodBalanceUserProfile | undefined {
  const goals = (row.nutrition_goals ?? []) as FoodBalanceUserProfile["goals"];
  if (!goals || goals.length === 0) return undefined;

  return {
    goals,
    dateOfBirth: row.date_of_birth ?? undefined,
    age: row.age ?? undefined,
    heightCm: row.height_cm ?? undefined,
    currentWeightKg: row.weight_kg ?? undefined,
    metabolicEquationSex: metabolicSexFromGender(row.gender),
    activityLevel: row.derived_activity_level
      ? mapDerivedToLegacyActivityLevel(row.derived_activity_level as DerivedActivityLevel)
      : ((row.activity_level as FoodBalanceUserProfile["activityLevel"]) ?? undefined),
    targetWeightKg: row.target_weight_kg ?? undefined,
    resistanceTraining: (row.resistance_training_status as FoodBalanceUserProfile["resistanceTraining"]) ?? undefined,
    strengthExerciseFrequency: (row.strength_exercise_frequency as FoodBalanceUserProfile["strengthExerciseFrequency"]) ?? undefined,
    preferredUnits: (row.preferred_units as FoodBalanceUserProfile["preferredUnits"]) ?? undefined,
  };
}
