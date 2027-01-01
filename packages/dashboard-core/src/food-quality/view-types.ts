import type { FoodQualityCategoryTotal, FoodQualityContributor, FoodQualityPeriod, FoodQualityTrendPoint, FoodQualityStatus } from "./calculate";
import type { GoalSetBy } from "./goals";
import type { FoodQualityInsight } from "./insights";
import type { ClassificationSource, DiscretionaryType, FoodQualityCategory, FoodQualityComponent, FoodQualityConfidence, FoodQualityQuestion, NovaGroup } from "./types";

// What the server sends the web and the app, so both draw the same thing.

export interface FoodQualityPermissions {
  setTarget: boolean;
  enable: boolean;
  /** Decide whether the client may change the target. Coaches only. */
  lock: boolean;
  correct: boolean;
  /** Mark a classification as checked. Coaches only. */
  review: boolean;
}

export interface FoodQualityMealDetail {
  mealId: string;
  loggedAt: string;
  localDate: string;
  mealType: string | null;
  title: string;
  photoUrl: string | null;
  totalKcal: number;
  discretionaryKcal: number;
  unknownKcal: number;
  classification: FoodQualityCategory;
  confidence: FoodQualityConfidence;
  source: ClassificationSource;
  reason: string;
  components: FoodQualityComponent[];
  /** Still waiting for an answer. */
  question: FoodQualityQuestion | null;
  reviewStatus: "not_needed" | "unreviewed" | "reviewed";
  /** No classification yet. */
  pending: boolean;
  frameworkVersion: string | null;
}

export interface FoodQualityGoalEntry {
  id: string;
  targetPercentage: number;
  enabled: boolean;
  clientCanEdit: boolean;
  /** "you", "your coach, Ravi"... as the reader would say it. */
  setByText: string;
  from: string;
  to: string | null;
  changedAt: string;
}

export interface FoodQualityCorrection {
  id: string;
  mealId: string;
  foodName: string;
  from: string;
  to: string;
  byText: string;
  reason: string | null;
  appliesToFuture: boolean;
  at: string;
}

export interface FoodQualitySavedFood {
  id: string;
  name: string;
  detail: string;
  byText: string;
  confirmedAt: string;
}

export interface FoodQualityRange {
  period: FoodQualityPeriod;
  trend: FoodQualityTrendPoint[];
  contributors: FoodQualityContributor[];
  categories: FoodQualityCategoryTotal[];
  /** The meals the contributors point at. */
  meals: Record<string, FoodQualityMealDetail>;
}

export interface FoodQualityView {
  /** "off": tracking isn't on, though there may be history. */
  state: "on" | "off";
  reader: "self" | "supporter";
  role: GoalSetBy;
  /** The tracked person's first name, for a supporter's view. */
  name: string | null;
  isCoachClient: boolean;
  permissions: FoodQualityPermissions;
  /** The setting now, including when it's off. Null if never set. */
  goal: FoodQualityGoalEntry | null;
  dailyCalorieGoal: number | null;
  timezone: string;
  today: string;
  /** Null when it's off. */
  data: {
    todayPeriod: FoodQualityPeriod;
    sevenDays: FoodQualityPeriod;
    previousSevenDays: FoodQualityPeriod;
    thirtyDays: FoodQualityPeriod;
    /** Thirty days; the last seven are the 7-day chart. */
    trend: FoodQualityTrendPoint[];
    contributors: { sevenDays: FoodQualityContributor[]; thirtyDays: FoodQualityContributor[] };
    categories: { sevenDays: FoodQualityCategoryTotal[]; thirtyDays: FoodQualityCategoryTotal[] };
    insights: FoodQualityInsight[];
    meals: Record<string, FoodQualityMealDetail>;
    /** Meals that could change the result, newest first. */
    toReview: string[];
    corrections: FoodQualityCorrection[];
    savedFoods: FoodQualitySavedFood[];
    /** The ones that came up most in thirty days, whatever their calories.
     * For coaches, like `opportunities`. */
    frequentFoods: Array<{ name: string; times: number }>;
    opportunities: string[];
  } | null;
  goalHistory: FoodQualityGoalEntry[];
}

export type FoodQualityActionResult<T = object> =
  | ({ ok: true } & T)
  | { ok: false; kind: "not_found" | "forbidden" | "unavailable" | "invalid" | "write_failed"; message: string };

/** A correction, as sent to the server. */
export interface FoodQualityCorrectionInput {
  mealId: string;
  componentKey: string;
  category: FoodQualityCategory;
  discretionaryType?: DiscretionaryType | null;
  novaGroup?: NovaGroup | null;
  /** 0 to 1, for "Partly discretionary". */
  discretionaryShare?: number | null;
  reason?: string | null;
  applyToFuture?: boolean;
}

export interface FoodQualityClientRow {
  clientId: string;
  name: string;
  enabled: boolean;
  /** Null when never set. */
  targetPercentage: number | null;
  clientCanEdit: boolean;
  setByText: string | null;
  individuallySet: boolean;
  sevenDays: { percentage: number | null; maxPercentage: number | null; difference: number | null } | null;
  thirtyDays: { percentage: number | null } | null;
  status: FoodQualityStatus | null;
  trend: { change: number; direction: "improving" | "declining" | "steady" } | null;
  classifiedShare: number | null;
  mealsToReview: number;
  sharingPaused: boolean;
}

export interface FoodQualityOverview {
  clients: FoodQualityClientRow[];
  coachDefault: { targetPercentage: number; enabled: boolean; clientCanEdit: boolean } | null;
}
