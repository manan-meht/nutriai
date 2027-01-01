import {
  AMBIGUITIES,
  EVIDENCE_CONFIDENCE,
  NOT_SURE_OPTION,
  PROCESSED_TOPPINGS,
  UNRECOGNISED_FOOD,
  type AmbiguityOutcome,
  type AmbiguityRule,
} from "./ambiguities";
import { FOOD_QUALITY_CONFIG, FOOD_QUALITY_FRAMEWORK_VERSION } from "./framework";
import { containsAny, findPhrase, foodKey, foodTokens, splitFoodName } from "./names";
import { PREPARATION_CUES, REFERENCE_COMBINATIONS, REFERENCE_FOODS, type ReferenceGroup } from "./reference-foods";
import type {
  AiFoodQualityLabel,
  AssessableFood,
  ClassificationSource,
  DiscretionaryType,
  FoodQualityAnswer,
  FoodQualityCategory,
  FoodQualityComponent,
  FoodQualityConfidence,
  FoodQualityOverride,
  FoodQualityQuestion,
  MealFoodQuality,
  NovaGroup,
  PreparationContext,
  SavedFoodRule,
} from "./types";

// Classifies a meal, one component at a time.
//
// What decides, strongest first:
//   1. a person's or coach's correction of this meal
//   2. their saved rule for this food
//   3. their answer to the question about it
//   4. the reference foods and ambiguity rules, with the evidence at hand
//   5. the food model's own label, for foods the rules don't know
// and otherwise the food stays UNKNOWN. Unknown calories are kept apart from
// both sides of the sum: they're never counted as discretionary, and never
// taken to be fine.
//
// Everything is arithmetic on the calories passed in. The model is never
// asked for a total or a percentage.

// ---- Lookup tables, built once --------------------------------------------

interface Phrase<T> {
  tokens: string[];
  value: T;
}

const REFERENCE_PHRASES: Array<Phrase<ReferenceGroup>> = REFERENCE_FOODS.flatMap((g) => g.match.map((m) => ({ tokens: foodTokens(m), value: g })));
const AMBIGUITY_PHRASES: Array<Phrase<AmbiguityRule>> = AMBIGUITIES.flatMap((a) => a.match.map((m) => ({ tokens: foodTokens(m), value: a })));
const COMBINATION_PHRASES = REFERENCE_COMBINATIONS.flatMap((c) => c.match.map((m) => ({ tokens: foodTokens(m), value: c })));
const TOPPING_PHRASES = PROCESSED_TOPPINGS.map(foodTokens);
const CUE_PHRASES: Array<{ preparation: PreparationContext; phrases: string[][] }> = [
  { preparation: "homemade", phrases: PREPARATION_CUES.homemade.map(foodTokens) },
  { preparation: "fast_food_chain", phrases: PREPARATION_CUES.fast_food_chain.map(foodTokens) },
  { preparation: "packaged", phrases: PREPARATION_CUES.packaged.map(foodTokens) },
  { preparation: "restaurant", phrases: PREPARATION_CUES.restaurant.map(foodTokens) },
];
/** "zero sugar", "diet": a soft drink with these has nothing to count. */
const ZERO_SUGAR_PHRASES = ["diet", "zero", "zero sugar", "sugar free", "sugarfree", "no sugar"].map(foodTokens);
const ADDED_SUGAR_ID = "added_sugar";

interface Match<T> {
  value: T;
  length: number;
  end: number;
}

/** The longest phrase found; on a tie, the one nearest the end of the name. */
function bestMatch<T>(tokens: string[], phrases: Array<Phrase<T>>): Match<T> | null {
  let best: Match<T> | null = null;
  for (const p of phrases) {
    const at = findPhrase(tokens, p.tokens);
    if (at < 0) continue;
    const end = at + p.tokens.length;
    if (!best || p.tokens.length > best.length || (p.tokens.length === best.length && end > best.end)) {
      best = { value: p.value, length: p.tokens.length, end };
    }
  }
  return best;
}

// ---- One food --------------------------------------------------------------

/** Part of a food before its calories are made whole numbers. */
interface Piece {
  key: string;
  name: string;
  partOf: string | null;
  kcal: number;
  category: FoodQualityCategory;
  nova: NovaGroup | null;
  type: DiscretionaryType | null;
  /** Shares of this piece's calories. */
  counted: number;
  unknown: number;
  alcohol: boolean;
  confidence: FoodQualityConfidence;
  source: ClassificationSource;
  reason: string;
  /** What would settle it. */
  open?: { rule: AmbiguityRule; usualShare: number | null; answered: boolean };
}

interface Evidence {
  /** The person's own words about this meal, if they wrote any. */
  said: string[];
  answers: FoodQualityAnswer[];
  rules: SavedFoodRule[];
  overrides: FoodQualityOverride[];
}

const countsFully = (category: FoodQualityCategory) => (category === "DISCRETIONARY" ? 1 : 0);

function preparationIn(tokens: string[]): PreparationContext | null {
  for (const cue of CUE_PHRASES) if (containsAny(tokens, cue.phrases)) return cue.preparation;
  return null;
}

/** A person's correction or saved rule, applied to a whole piece. */
function fromDecision(
  base: Pick<Piece, "key" | "name" | "partOf" | "kcal">,
  d: Pick<FoodQualityOverride, "category" | "discretionaryType" | "novaGroup" | "discretionaryShare">,
  source: ClassificationSource,
  reason: string,
  previous?: Piece
): Piece {
  const counted = d.category === "MIXED" ? clampShare(d.discretionaryShare ?? 0.5) : countsFully(d.category);
  return {
    ...base,
    category: d.category,
    nova: d.novaGroup ?? previous?.nova ?? null,
    type: counted > 0 ? (d.discretionaryType ?? previous?.type ?? "other") : null,
    counted,
    unknown: 0,
    alcohol: counted > 0 && (d.discretionaryType ?? previous?.type) === "alcohol",
    confidence: "HIGH",
    source,
    reason,
  };
}

/** Every cue the rules look for, so a message can be reduced to them. */
const ALL_CUES: string[][] = [
  ...CUE_PHRASES.flatMap((c) => c.phrases),
  ...[...AMBIGUITIES, UNRECOGNISED_FOOD].flatMap((a) => a.options.flatMap((o) => o.cues.map(foodTokens))),
];

/**
 * The words in a message that bear on how the food was made ("homemade",
 * "with sugar", a chain's name), and nothing else of it. This is what is
 * kept with the meal, so it can be worked out again without keeping what
 * the person wrote. Null when there are none.
 */
export function preparationCues(message: string | null | undefined): string | null {
  if (!message) return null;
  const tokens = foodTokens(message);
  const found = ALL_CUES.filter((p) => findPhrase(tokens, p) >= 0).sort((a, b) => b.length - a.length);
  // "with sugar" makes a separate "sugar" redundant.
  const kept = found.filter((p, i) => !found.slice(0, i).some((longer) => findPhrase(longer, p) >= 0));
  return kept.length ? kept.map((p) => p.join(" ")).join(", ").slice(0, 300) : null;
}

const clampShare = (n: number) => Math.min(1, Math.max(0, n));

/** Which option of an ambiguous food the evidence points to. */
function settle(rule: AmbiguityRule, key: string, food: AssessableFood, evidence: Evidence): { optionId: string; confidence: FoodQualityConfidence; source: ClassificationSource } | "not_sure" | null {
  const answer = evidence.answers.find((a) => a.questionId === rule.id && a.componentKey === key);
  if (answer) {
    if (answer.optionId === NOT_SURE_OPTION.id) return "not_sure";
    if (rule.options.some((o) => o.id === answer.optionId)) {
      return { optionId: answer.optionId, confidence: EVIDENCE_CONFIDENCE.answer, source: "USER_CONFIRMED" };
    }
  }

  const name = foodTokens(food.name);
  const brand = food.ai?.brand ? foodTokens(food.ai.brand) : [];
  const byWords = (tokens: string[]): string | null => {
    if (tokens.length === 0) return null;
    const preparation = preparationIn(tokens);
    for (const o of rule.options) {
      if (containsAny(tokens, o.cues.map(foodTokens)) || (preparation && o.preparation?.includes(preparation))) return o.id;
    }
    return null;
  };

  const said = byWords(evidence.said);
  const named = byWords(name);
  // What's in the food's own name is about this food. What the person wrote
  // may be about another one on the plate, so the name goes first.
  if (named) {
    const confirmed = said === named && preparationIn(name) !== "fast_food_chain";
    return { optionId: named, confidence: confirmed ? EVIDENCE_CONFIDENCE.said : EVIDENCE_CONFIDENCE.name, source: confirmed ? "USER_CONFIRMED" : "REFERENCE" };
  }
  if (said) {
    // A chain's name is evidence of how it was made, not proof.
    const chain = preparationIn(evidence.said) === "fast_food_chain";
    return { optionId: said, confidence: chain ? EVIDENCE_CONFIDENCE.name : EVIDENCE_CONFIDENCE.said, source: "USER_CONFIRMED" };
  }
  const branded = byWords(brand);
  if (branded) return { optionId: branded, confidence: EVIDENCE_CONFIDENCE.name, source: "REFERENCE" };

  if (rule.proteinTest && food.proteinG != null && food.calories > 0) {
    const share = (food.proteinG * 4) / food.calories;
    const high = share >= FOOD_QUALITY_CONFIG.highProteinEnergyShare;
    return { optionId: high ? rule.proteinTest.high : rule.proteinTest.low, confidence: EVIDENCE_CONFIDENCE.nutrition, source: "REFERENCE" };
  }

  // The model's reading of the photo, unless it says it's guessing.
  const ai = food.ai;
  if (ai && ai.preparation !== "unknown" && ai.confidence !== "LOW" && ai.basis !== "guess") {
    const option = rule.options.find((o) => o.preparation?.includes(ai.preparation));
    if (option) return { optionId: option.id, confidence: EVIDENCE_CONFIDENCE.model, source: "AI" };
  }
  // For sweetened-or-not questions the model's label says it directly.
  if (ai && !rule.options.some((o) => o.preparation?.includes("fast_food_chain")) && ai.confidence === "HIGH" && ai.basis !== "guess" && ai.category) {
    const wanted = ai.category === "DISCRETIONARY" || ai.category === "MIXED";
    const option = rule.options.find((o) => (o.outcome.category === "DISCRETIONARY" || o.outcome.category === "MIXED") === wanted);
    if (option) return { optionId: option.id, confidence: EVIDENCE_CONFIDENCE.model, source: "AI" };
  }

  if (rule.assume) return { optionId: rule.assume, confidence: EVIDENCE_CONFIDENCE.assumed, source: "REFERENCE" };
  return null;
}

function piecesFromOutcome(
  base: Pick<Piece, "key" | "name" | "partOf" | "kcal">,
  o: AmbiguityOutcome,
  how: { confidence: FoodQualityConfidence; source: ClassificationSource }
): Piece[] {
  const { confidence, source } = how;
  if (o.category === "MIXED") {
    const share = o.share ?? 0.5;
    return [
      { ...base, kcal: base.kcal * (1 - share), category: "WHOLE_FOOD", nova: 1, type: null, counted: 0, unknown: 0, alcohol: false, confidence, source, reason: o.reason },
      {
        key: `${base.key}>${foodKey(o.partName ?? "added sugar")}`,
        name: o.partName ?? "Added sugar",
        partOf: base.partOf ?? base.name,
        kcal: base.kcal * share,
        category: "DISCRETIONARY",
        nova: o.nova,
        type: o.type ?? "other",
        counted: 1,
        unknown: 0,
        alcohol: false,
        // How much is an estimate even when that there is some is certain.
        confidence: confidence === "HIGH" ? "MEDIUM" : confidence,
        source,
        reason: o.reason,
      },
    ];
  }
  const counted = countsFully(o.category);
  return [
    { ...base, category: o.category, nova: o.nova, type: counted ? (o.type ?? "other") : null, counted, unknown: 0, alcohol: false, confidence, source, reason: o.reason },
  ];
}

/** A food nothing has settled, with what would settle it. */
function unsettled(base: Pick<Piece, "key" | "name" | "partOf" | "kcal">, rule: AmbiguityRule, answered: boolean, ai: AiFoodQualityLabel | null | undefined): Piece[] {
  const open = { rule, usualShare: rule.usualShare, answered };
  if (rule.maxShare < 1) {
    // Only part of it is in doubt: the milk in a coffee isn't.
    return [
      { ...base, kcal: base.kcal * (1 - rule.maxShare), category: "WHOLE_FOOD", nova: 1, type: null, counted: 0, unknown: 0, alcohol: false, confidence: "MEDIUM", source: "REFERENCE", reason: "The part that isn't in doubt." },
      {
        key: `${base.key}>${foodKey(rule.partName ?? "possible added sugar")}`,
        name: rule.partName ?? "Possible added sugar",
        partOf: base.partOf ?? base.name,
        kcal: base.kcal * rule.maxShare,
        category: "UNKNOWN",
        nova: null,
        type: rule.partType,
        counted: 0,
        unknown: 1,
        alcohol: false,
        confidence: "LOW",
        source: "NONE",
        reason: "We can't tell yet whether sugar was added.",
        open: { ...open, usualShare: rule.usualShare == null ? null : rule.usualShare / rule.maxShare },
      },
    ];
  }
  return [
    {
      ...base,
      category: "UNKNOWN",
      nova: ai?.novaGroup ?? null,
      type: rule.partType,
      counted: 0,
      unknown: 1,
      alcohol: false,
      confidence: "LOW",
      source: "NONE",
      reason: "How this was made decides whether it counts, and that isn't clear yet.",
      open,
    },
  ];
}

function fromReference(base: Pick<Piece, "key" | "name" | "partOf" | "kcal">, group: ReferenceGroup, food: AssessableFood, tokens: string[], evidence: Evidence, parentIsDrink: boolean): Piece {
  const zero = group.zeroCalorie === true || (group.id === "sugary_drinks" && containsAny(tokens, ZERO_SUGAR_PHRASES));
  const counted = zero ? 0 : countsFully(group.category);
  const homemade = preparationIn(tokens) === "homemade" || preparationIn(evidence.said) === "homemade" || (food.ai?.preparation === "homemade" && food.ai.confidence !== "LOW");
  const type = group.type ?? null;
  return {
    ...base,
    category: group.category,
    nova: homemade && group.novaHomemade ? group.novaHomemade : (group.nova ?? food.ai?.novaGroup ?? null),
    type: counted ? (group.id === ADDED_SUGAR_ID && parentIsDrink ? "sugary_beverages" : type) : null,
    counted,
    unknown: 0,
    alcohol: group.alcohol === true,
    confidence: group.confidence ?? "HIGH",
    source: "REFERENCE",
    reason: zero ? "A zero-calorie drink, so nothing counts." : group.reason,
  };
}

function fromModel(base: Pick<Piece, "key" | "name" | "partOf" | "kcal">, ai: AiFoodQualityLabel): Piece | null {
  const category = ai.category;
  if (!category || category === "UNKNOWN" || category === "MIXED") return null;
  const certain = ai.basis === "label" || ai.basis === "user_said";
  const confidence: FoodQualityConfidence = ai.confidence === "HIGH" && !certain ? "MEDIUM" : ai.confidence;
  const counted = countsFully(category);
  const piece: Piece = {
    ...base,
    category,
    nova: ai.novaGroup,
    type: counted ? (ai.discretionaryType ?? "other") : null,
    counted,
    unknown: 0,
    alcohol: ai.discretionaryType === "alcohol",
    confidence,
    source: "AI",
    reason: counted ? "Recognised as a food eaten mainly for enjoyment." : "Recognised as part of a nourishing meal.",
  };
  if (confidence !== "LOW") return piece;
  // Too unsure to count either way. If it's too small to ask about, the
  // model's own reading is the estimate.
  return {
    ...piece,
    category: "UNKNOWN",
    type: ai.discretionaryType ?? "other",
    counted: 0,
    unknown: 1,
    source: "NONE",
    reason: "We aren't sure enough about this food to classify it.",
    open: { rule: UNRECOGNISED_FOOD, usualShare: counted, answered: false },
  };
}

const DRINK_IDS = new Set(["coffee", "tea", "lassi"]);

/** Classifies one named food that isn't made of listed parts. */
function classifyNamed(base: Pick<Piece, "key" | "name" | "partOf" | "kcal">, food: AssessableFood, evidence: Evidence, parentIsDrink = false): Piece[] {
  const tokens = foodTokens(food.name);

  const combination = bestMatch(tokens, COMBINATION_PHRASES);
  if (combination) {
    return combination.value.parts.flatMap((p) =>
      classifyNamed(
        { key: `${base.key}>${foodKey(p.name)}`, name: p.name, partOf: base.partOf ?? base.name, kcal: base.kcal * p.share },
        { name: p.name, calories: base.kcal * p.share, ai: null },
        evidence
      )
    );
  }

  const reference = bestMatch(tokens, REFERENCE_PHRASES);
  const ambiguity = bestMatch(tokens, AMBIGUITY_PHRASES);

  // Several foods in one name ("burger and fries") can only share the
  // calories out evenly, which is a guess and is marked as one. A phrase
  // that runs across the join ("mac and cheese") is one food.
  const parts = splitFoodName(food.name);
  const spansJoin = [reference, ambiguity].some((m) => m && parts.every((p) => foodTokens(p).length < m.length));
  if (parts.length > 1 && !spansJoin) {
    const known = parts.filter((p) => bestMatch(foodTokens(p), REFERENCE_PHRASES) || bestMatch(foodTokens(p), AMBIGUITY_PHRASES));
    if (known.length > 1) {
      // Sugar, jam or syrup with something is a small part of it.
      const isSugar = (p: string) => bestMatch(foodTokens(p), REFERENCE_PHRASES)?.value.id === ADDED_SUGAR_ID;
      const sugars = known.filter(isSugar).length;
      const others = known.length - sugars;
      const sugarShare = others === 0 ? 1 / known.length : Math.min(0.25, 0.5 / Math.max(1, sugars));
      const otherShare = others === 0 ? 0 : (1 - sugarShare * sugars) / others;
      const drink = known.some((p) => {
        const a = bestMatch(foodTokens(p), AMBIGUITY_PHRASES);
        return a != null && DRINK_IDS.has(a.value.id);
      });
      const pieces = known.flatMap((p) => {
        const kcal = base.kcal * (isSugar(p) ? sugarShare : otherShare);
        // The sugar is listed by itself, so the drink isn't asked about too.
        const said = sugars > 0 && drink && !isSugar(p) ? foodTokens(`${p} no sugar`) : evidence.said;
        return classifyNamed(
          { key: `${base.key}>${foodKey(p)}`, name: capitalise(p), partOf: base.partOf ?? base.name, kcal },
          { name: p, calories: kcal, ai: null },
          { ...evidence, said },
          drink
        );
      });
      const allSame = pieces.every((p) => p.counted === pieces[0].counted && p.unknown === 0);
      return allSame ? pieces : pieces.map((p) => ({ ...p, confidence: p.confidence === "LOW" ? "LOW" : "MEDIUM" }));
    }
  }

  // The more specific of the two wins: "instant noodles" over "noodles",
  // "pizza dough" over "pizza", and "pizza" over "cheese" in "cheese pizza".
  const useReference =
    reference != null && (ambiguity == null || reference.length > ambiguity.length || (reference.length === ambiguity.length && reference.end > ambiguity.end));
  if (useReference) return [fromReference(base, reference.value, food, tokens, evidence, parentIsDrink)];

  if (ambiguity) {
    const rule = ambiguity.value;
    const settled = settle(rule, base.key, food, evidence);
    if (settled && settled !== "not_sure") {
      const option = rule.options.find((o) => o.id === settled.optionId)!;
      const pieces = piecesFromOutcome(base, option.outcome, settled);
      // "Homemade pepperoni pizza": the pizza doesn't count, the pepperoni does.
      const topping = option.outcome.category === "TRADITIONAL_PREPARATION" && !base.partOf ? TOPPING_PHRASES.find((t) => findPhrase(tokens, t) >= 0) : undefined;
      if (topping) {
        const share = FOOD_QUALITY_CONFIG.processedToppingShare;
        const name = PROCESSED_TOPPINGS[TOPPING_PHRASES.indexOf(topping)];
        const meat = bestMatch(topping, REFERENCE_PHRASES)!.value;
        return [
          { ...pieces[0], kcal: base.kcal * (1 - share) },
          {
            ...fromReference({ key: `${base.key}>${foodKey(name)}`, name: capitalise(name), partOf: base.name, kcal: base.kcal * share }, meat, { name, calories: 0 }, topping, evidence, false),
            confidence: "MEDIUM",
          },
        ];
      }
      return pieces;
    }
    return unsettled(base, rule, settled === "not_sure", food.ai);
  }

  // The rules don't know it.
  const answer = evidence.answers.find((a) => a.questionId === UNRECOGNISED_FOOD.id && a.componentKey === base.key);
  if (answer && answer.optionId !== NOT_SURE_OPTION.id) {
    const option = UNRECOGNISED_FOOD.options.find((o) => o.id === answer.optionId);
    if (option) return piecesFromOutcome(base, option.outcome, { confidence: "HIGH", source: "USER_CONFIRMED" });
  }
  const modelled = food.ai ? fromModel(base, food.ai) : null;
  if (modelled) return [answer && modelled.open ? { ...modelled, open: { ...modelled.open, answered: true } } : modelled];
  return unsettled(base, UNRECOGNISED_FOOD, answer != null, food.ai);
}

const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Whether a saved rule is about this food. Brand and preparation, when the
 * rule has them, must match: a rule for a homemade pizza says nothing about
 * one from a chain. */
function ruleApplies(rule: SavedFoodRule, food: AssessableFood, evidence: Evidence): boolean {
  if (rule.foodKey !== foodKey(food.name)) return false;
  const tokens = [...foodTokens(food.name), "|", ...(food.ai?.brand ? foodTokens(food.ai.brand) : []), "|", ...evidence.said];
  if (rule.brand && findPhrase(tokens, foodTokens(rule.brand)) < 0) return false;
  if (rule.variant && findPhrase(tokens, foodTokens(rule.variant)) < 0) return false;
  const seen = preparationIn(tokens);
  return !rule.preparation || rule.preparation === "unknown" || seen == null || seen === rule.preparation;
}

function classifyFood(food: AssessableFood, evidence: Evidence): Piece[] {
  const key = foodKey(food.name) || "food";
  const base = { key, name: food.name, partOf: null, kcal: food.calories };

  const correction = evidence.overrides.find((o) => o.componentKey === key);
  const saved = evidence.rules.find((r) => ruleApplies(r, food, evidence));
  let pieces: Piece[];
  if (correction) {
    pieces = [correctedPiece(base, correction)];
  } else if (saved) {
    pieces = [fromDecision(base, saved, "SAVED_RULE", saved.by === "coach" ? "Classified the way the coach confirmed for this food." : "Classified the way you confirmed for this food.")];
  } else {
    const whole = classifyNamed(base, food, evidence);
    // The model's parts refine a food that is freshly made or unrecognised.
    // When the whole product counts, or how it was made is still open, its
    // ingredients don't change that, and counting both would count twice.
    const wholeCounts = whole.every((p) => p.counted === 1);
    const stillOpen = whole.some((p) => {
      if (p.unknown === 0 || !p.open || p.open.rule.id === UNRECOGNISED_FOOD.id) return false;
      // Sugar in a drink can't be seen, but it can be read or told.
      return p.open.rule.maxShare === 1 || food.ai?.basis === "guess" || food.ai?.basis === "visible";
    });
    const parts = (food.ai?.parts ?? []).filter((p) => p.calories > 0 && foodKey(p.name) !== key);
    pieces = !wholeCounts && !stillOpen && parts.length > 1 ? classifyParts(food, key, parts, whole[0], evidence) : whole;
  }
  return pieces.map((p) => {
    const o = p.key === key ? undefined : evidence.overrides.find((x) => x.componentKey === p.key);
    return o ? correctedPiece(p, o, p) : p;
  });
}

function correctedPiece(base: Pick<Piece, "key" | "name" | "partOf" | "kcal">, o: FoodQualityOverride, previous?: Piece): Piece {
  return fromDecision(base, o, o.by === "coach" ? "COACH_CORRECTED" : "USER_CORRECTED", o.by === "coach" ? "Corrected by the coach." : "Corrected by hand.", previous);
}

function classifyParts(food: AssessableFood, key: string, parts: AiFoodQualityLabel["parts"], whole: Piece, evidence: Evidence): Piece[] {
  const sum = parts.reduce((s, p) => s + p.calories, 0);
  const isDrink = DRINK_IDS.has(bestMatch(foodTokens(food.name), AMBIGUITY_PHRASES)?.value.id ?? "");
  // The parts' own calories are rescaled to the item's, which the rest of
  // the product has already checked. If they were far apart the split is a
  // rough one.
  const rough = food.calories > 0 && (sum / food.calories > 1.5 || sum / food.calories < 0.67);
  return parts.flatMap((p) => {
    const kcal = (food.calories * p.calories) / sum;
    const label: AiFoodQualityLabel = {
      novaGroup: p.novaGroup,
      category: p.category,
      discretionaryType: p.discretionaryType,
      preparation: food.ai!.preparation,
      brand: food.ai!.brand,
      basis: food.ai!.basis,
      confidence: food.ai!.confidence,
      parts: [],
    };
    const pieces = classifyNamed({ key: `${key}>${foodKey(p.name)}`, name: capitalise(p.name), partOf: food.name, kcal }, { name: p.name, calories: kcal, ai: label }, evidence, isDrink);
    return pieces.map((piece) => ({
      ...piece,
      // An ingredient the rules don't know, in a dish they do, goes with the dish.
      ...(piece.unknown > 0 && piece.open?.rule.id === UNRECOGNISED_FOOD.id && whole.unknown === 0
        ? { category: whole.category, counted: 0, unknown: 0, type: null, confidence: "MEDIUM" as const, source: whole.source, reason: whole.reason, open: undefined }
        : {}),
      ...(rough && piece.confidence === "HIGH" ? { confidence: "MEDIUM" as const } : {}),
    }));
  });
}

// ---- The meal --------------------------------------------------------------

/** Whole numbers that add up to `total`, in proportion to `values`. */
export function apportion(values: number[], total: number): number[] {
  const sum = values.reduce((a, b) => a + b, 0);
  if (total <= 0 || values.length === 0) return values.map(() => 0);
  const exact = values.map((v) => (sum > 0 ? (v / sum) * total : total / values.length));
  const out = exact.map(Math.floor);
  let left = total - out.reduce((a, b) => a + b, 0);
  const byRemainder = exact.map((v, i) => ({ i, r: v - Math.floor(v) })).sort((a, b) => b.r - a.r || a.i - b.i);
  for (const { i } of byRemainder) {
    if (left <= 0) break;
    out[i]++;
    left--;
  }
  return out;
}

/** The smallest doubt worth a question: 100 kcal or 5% of the daily goal,
 * whichever is lower (configurable). */
export function materialityThreshold(dailyCalorieGoal: number | null | undefined): number {
  const { minKcal, dailyGoalShare } = FOOD_QUALITY_CONFIG.clarification;
  return dailyCalorieGoal && dailyCalorieGoal > 0 ? Math.min(minKcal, dailyCalorieGoal * dailyGoalShare) : minKcal;
}

export interface AssessMealInput {
  foods: AssessableFood[];
  /** The meal's calories as shown everywhere else. The components always add
   * up to this. */
  totalCalories: number;
  /** What the person wrote with the meal, if anything. */
  said?: string | null;
  answers?: FoodQualityAnswer[];
  rules?: SavedFoodRule[];
  overrides?: FoodQualityOverride[];
  dailyCalorieGoal?: number | null;
}

/** Classifies a meal. Pure: the same input always gives the same answer, and
 * nobody's target is part of the input. */
export function assessMeal(input: AssessMealInput): MealFoodQuality {
  const total = Math.max(0, Math.round(Number.isFinite(input.totalCalories) ? input.totalCalories : 0));
  const evidence: Evidence = {
    said: input.said ? foodTokens(input.said) : [],
    answers: input.answers ?? [],
    rules: input.rules ?? [],
    overrides: input.overrides ?? [],
  };
  const foods = input.foods.filter((f) => f.name?.trim()).map((f) => ({ ...f, calories: Math.max(0, Number.isFinite(f.calories) ? f.calories : 0) }));
  const listed = foods.reduce((s, f) => s + f.calories, 0);
  const threshold = materialityThreshold(input.dailyCalorieGoal);

  // Reconcile the foods to the meal's total before anything is counted. No
  // food has calories but the meal does: they share it evenly.
  const scaled = foods.map((f) => ({
    ...f,
    proteinG: f.proteinG != null && listed > 0 ? (f.proteinG * total) / listed : f.proteinG,
    calories: listed > 0 ? (f.calories * total) / listed : foods.length ? total / foods.length : 0,
  }));
  let pieces = uniqueKeys(scaled.flatMap((f) => classifyFood(f, evidence)));
  if (pieces.length === 0 && total > 0) {
    pieces = unsettled({ key: "meal", name: "Meal", partOf: null, kcal: total }, UNRECOGNISED_FOOD, false, null);
  }

  // A doubt too small to ask about takes the usual value, as an estimate.
  pieces = pieces.map((p) => {
    if (p.unknown === 0 || !p.open || p.open.usualShare == null || p.kcal * p.unknown >= threshold) return p;
    const counted = p.open.usualShare;
    return {
      ...p,
      category: counted === 0 ? "TRADITIONAL_PREPARATION" : counted === 1 ? "DISCRETIONARY" : "MIXED",
      type: counted > 0 ? p.type : null,
      counted,
      unknown: 0,
      source: p.source === "NONE" ? "REFERENCE" : p.source,
      reason: "An estimate, based on how this is usually made.",
      open: undefined,
    } satisfies Piece;
  });

  const kcal = apportion(pieces.map((p) => p.kcal), total);
  const components: FoodQualityComponent[] = pieces.map((p, i) => ({
    key: p.key,
    name: p.name,
    partOf: p.partOf,
    calories: kcal[i],
    novaGroup: p.nova,
    category: p.category,
    discretionaryType: p.type,
    discretionaryCalories: Math.round(kcal[i] * p.counted),
    unknownCalories: Math.round(kcal[i] * p.unknown),
    confidence: p.confidence,
    source: p.source,
    reason: p.reason,
  }));

  const sumOf = (pick: (c: FoodQualityComponent) => number) => components.reduce((s, c) => s + pick(c), 0);
  const discretionary = sumOf((c) => c.discretionaryCalories);
  const unknown = sumOf((c) => c.unknownCalories);

  return {
    frameworkVersion: FOOD_QUALITY_FRAMEWORK_VERSION,
    classification: mealClassification(components, total, discretionary, unknown),
    totalCalories: total,
    discretionaryCalories: discretionary,
    unknownCalories: unknown,
    upfCalories: sumOf((c) => (c.novaGroup === 4 ? c.calories : 0)),
    novaUnknownCalories: sumOf((c) => (c.novaGroup == null ? c.calories : 0)),
    alcoholCalories: pieces.reduce((s, p, i) => s + (p.alcohol ? kcal[i] : 0), 0),
    confidence: mealConfidence(components, total, unknown, threshold),
    source: mealSource(components),
    reason: mealReason(components, discretionary, unknown),
    components,
    question: pickQuestion(pieces, kcal, threshold),
  };
}

/** The same food logged twice in a meal needs two keys. */
function uniqueKeys(pieces: Piece[]): Piece[] {
  const seen = new Map<string, number>();
  return pieces.map((p) => {
    const n = (seen.get(p.key) ?? 0) + 1;
    seen.set(p.key, n);
    return n === 1 ? p : { ...p, key: `${p.key}#${n}` };
  });
}

function pickQuestion(pieces: Piece[], kcal: number[], threshold: number): FoodQualityQuestion | null {
  let best: { piece: Piece; potential: number } | null = null;
  pieces.forEach((piece, i) => {
    const potential = kcal[i] * piece.unknown;
    if (!piece.open || piece.open.answered || potential < threshold) return;
    if (!best || potential > best.potential) best = { piece, potential };
  });
  if (!best) return null;
  const { piece } = best as { piece: Piece; potential: number };
  const rule = piece.open!.rule;
  const subject = piece.partOf && rule.maxShare < 1 ? piece.partOf : piece.name;
  return {
    id: rule.id,
    // The food the answer is about, not its possible added sugar.
    componentKey: rule.maxShare < 1 ? piece.key.slice(0, piece.key.lastIndexOf(">")) : piece.key,
    foodName: subject,
    text: rule.question,
    // Rules list their options in the order evidence is checked. People read
    // them in the order the question says them.
    options: [
      ...rule.options
        .filter((o) => !o.hidden)
        .sort((a, b) => askedPosition(a.id) - askedPosition(b.id))
        .map((o) => ({ id: o.id, label: o.label })),
      { ...NOT_SURE_OPTION },
    ],
  };
}

const ASKED_ORDER = ["homemade", "local_restaurant", "fast_food_chain", "ready_made"];
/** Options not about preparation keep their own order (sort is stable). */
function askedPosition(optionId: string): number {
  const at = ASKED_ORDER.indexOf(optionId);
  return at < 0 ? ASKED_ORDER.length : at;
}

function mealClassification(components: FoodQualityComponent[], total: number, discretionary: number, unknown: number): FoodQualityCategory {
  if (components.length === 0) return "UNKNOWN";
  const only = components.every((c) => c.category === components[0].category) ? components[0].category : null;
  if (only) return only;
  if (total > 0 && discretionary >= total) return "DISCRETIONARY";
  if (discretionary > 0) return "MIXED";
  if (unknown > 0) return unknown * 2 >= total ? "UNKNOWN" : "MIXED";
  const byCategory = new Map<FoodQualityCategory, number>();
  for (const c of components) byCategory.set(c.category, (byCategory.get(c.category) ?? 0) + c.calories);
  // A meal that is mostly rice and dal is a traditional meal, diet cola or not.
  byCategory.delete("DISCRETIONARY");
  return [...byCategory.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "UNKNOWN";
}

function mealConfidence(components: FoodQualityComponent[], total: number, unknown: number, threshold: number): FoodQualityConfidence {
  if (components.length === 0) return "LOW";
  if (unknown >= threshold || (total > 0 && unknown / total > 0.25)) return "LOW";
  const at = (level: FoodQualityConfidence) => components.filter((c) => c.confidence === level).reduce((s, c) => s + c.calories, 0);
  if (total > 0 && at("LOW") / total > 0.5) return "LOW";
  return total > 0 && at("HIGH") / total >= 0.8 ? "HIGH" : "MEDIUM";
}

function mealSource(components: FoodQualityComponent[]): ClassificationSource {
  const order: ClassificationSource[] = ["COACH_CORRECTED", "USER_CORRECTED", "USER_CONFIRMED", "SAVED_RULE", "AI", "REFERENCE"];
  return order.find((s) => components.some((c) => c.source === s)) ?? "NONE";
}

function listNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

function mealReason(components: FoodQualityComponent[], discretionary: number, unknown: number): string {
  const counted = components.filter((c) => c.discretionaryCalories > 0).sort((a, b) => b.discretionaryCalories - a.discretionaryCalories);
  const open = components.filter((c) => c.unknownCalories > 0);
  const label = (c: FoodQualityComponent) => (c.partOf && c.partOf !== c.name ? `${c.name.toLowerCase()} in the ${c.partOf.toLowerCase()}` : c.name.toLowerCase());
  const sentences: string[] = [];
  if (counted.length) {
    const names = [...new Set(counted.slice(0, 3).map(label))];
    sentences.push(`${capitalise(listNames(names))} ${names.length > 1 ? "contribute" : "contributes"} ${discretionary} discretionary calories.`);
  }
  if (open.length) {
    const names = [...new Set(open.slice(0, 2).map((c) => (c.partOf ?? c.name).toLowerCase()))];
    sentences.push(`Up to ${unknown} more could count, because we can't tell how the ${listNames(names)} ${names.length > 1 ? "were" : "was"} made.`);
  }
  if (sentences.length === 0) sentences.push(components.length ? "Nothing in this meal counts towards the discretionary budget." : "There's nothing to classify in this meal yet.");
  return sentences.join(" ");
}

/** Changes one component of an already classified meal and adds it up
 * again, leaving the others exactly as they were. Used when the meal was
 * classified with an earlier framework version: correcting one food must not
 * quietly move the rest of an old report to the new rules. */
export function correctStoredMeal(quality: MealFoodQuality, override: FoodQualityOverride): MealFoodQuality {
  const components = quality.components.map((c): FoodQualityComponent => {
    if (c.key !== override.componentKey) return c;
    const share = override.category === "MIXED" ? clampShare(override.discretionaryShare ?? 0.5) : countsFully(override.category);
    return {
      ...c,
      category: override.category,
      novaGroup: override.novaGroup ?? c.novaGroup,
      discretionaryType: share > 0 ? (override.discretionaryType ?? c.discretionaryType ?? "other") : null,
      discretionaryCalories: Math.round(c.calories * share),
      unknownCalories: 0,
      confidence: "HIGH",
      source: override.by === "coach" ? "COACH_CORRECTED" : "USER_CORRECTED",
      reason: override.by === "coach" ? "Corrected by the coach." : "Corrected by hand.",
    };
  });
  const sumOf = (pick: (c: FoodQualityComponent) => number) => components.reduce((s, c) => s + pick(c), 0);
  const total = quality.totalCalories;
  const discretionary = sumOf((c) => c.discretionaryCalories);
  const unknown = sumOf((c) => c.unknownCalories);
  return {
    ...quality,
    classification: mealClassification(components, total, discretionary, unknown),
    discretionaryCalories: discretionary,
    unknownCalories: unknown,
    upfCalories: sumOf((c) => (c.novaGroup === 4 ? c.calories : 0)),
    novaUnknownCalories: sumOf((c) => (c.novaGroup == null ? c.calories : 0)),
    alcoholCalories: sumOf((c) => (c.discretionaryType === "alcohol" ? c.discretionaryCalories : 0)),
    confidence: mealConfidence(components, total, unknown, materialityThreshold(null)),
    source: mealSource(components),
    reason: mealReason(components, discretionary, unknown),
    components,
    question: quality.question?.componentKey === override.componentKey ? null : quality.question,
  };
}
