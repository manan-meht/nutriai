import { DISCRETIONARY_TYPES } from "./framework";
import type { AiFoodQualityLabel, DiscretionaryType, FoodQualityCategory, FoodQualityConfidence, NovaGroup, PreparationContext } from "./types";

// Checks what the food model returned about one item before anything uses it.
// Anything out of range or misspelt becomes "not known" rather than an
// error: a bad label must never stop a meal from being logged.

const CATEGORIES: FoodQualityCategory[] = ["WHOLE_FOOD", "TRADITIONAL_PREPARATION", "FUNCTIONAL_PROCESSED", "DISCRETIONARY", "MIXED", "UNKNOWN"];
const PREPARATIONS: PreparationContext[] = ["homemade", "restaurant", "fast_food_chain", "packaged", "unknown"];
const MAX_PARTS = 12;

const nova = (v: unknown): NovaGroup | null => (v === 1 || v === 2 || v === 3 || v === 4 ? v : null);
const category = (v: unknown): FoodQualityCategory | null => {
  const s = typeof v === "string" ? v.trim().toUpperCase() : "";
  return CATEGORIES.includes(s as FoodQualityCategory) ? (s as FoodQualityCategory) : null;
};
const type = (v: unknown): DiscretionaryType | null => DISCRETIONARY_TYPES.find((t) => t.id === v)?.id ?? null;
const text = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() && v.trim().toLowerCase() !== "null" ? v.trim().slice(0, max) : null);

export function parseAiLabel(raw: unknown): AiFoodQualityLabel | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const confidence = typeof r.confidence === "string" ? r.confidence.toUpperCase() : "";
  const parts = Array.isArray(r.parts) ? r.parts : [];
  return {
    novaGroup: nova(r.nova_group),
    category: category(r.category),
    discretionaryType: type(r.discretionary_type),
    preparation: PREPARATIONS.includes(r.preparation as PreparationContext) ? (r.preparation as PreparationContext) : "unknown",
    brand: text(r.brand, 80),
    basis: r.basis === "label" || r.basis === "user_said" || r.basis === "visible" ? r.basis : "guess",
    confidence: (["HIGH", "MEDIUM", "LOW"].includes(confidence) ? confidence : "LOW") as FoodQualityConfidence,
    parts: parts.slice(0, MAX_PARTS).flatMap((p) => {
      if (!p || typeof p !== "object") return [];
      const part = p as Record<string, unknown>;
      const name = text(part.name, 120);
      const calories = Number(part.calories);
      if (!name || !Number.isFinite(calories) || calories < 0 || calories > 10_000) return [];
      return [{ name, calories, novaGroup: nova(part.nova_group), category: category(part.category), discretionaryType: type(part.discretionary_type) }];
    }),
  };
}
