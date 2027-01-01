import type { DiscretionaryType, FoodQualityCategory, FoodQualityConfidence, NovaGroup, PreparationContext } from "./types";

// Foods whose name alone doesn't say whether they count: a pizza can be a
// home-baked Margherita or an industrial cheese burst. Each rule lists the
// evidence that settles it, and the one short question to ask when nothing
// does. Data only; classify.ts applies it.

export interface AmbiguityOutcome {
  category: Exclude<FoodQualityCategory, "UNKNOWN">;
  nova: NovaGroup | null;
  type?: DiscretionaryType;
  /** For MIXED: how much of the food counts, and what that part is called.
   * An estimate, used when the amounts themselves aren't known. */
  share?: number;
  partName?: string;
  reason: string;
}

export interface AmbiguityRule {
  id: string;
  match: string[];
  question: string;
  /** What someone can answer. "Not sure" is added to every question. */
  options: Array<{
    id: string;
    label: string;
    outcome: AmbiguityOutcome;
    /** Words in the food's name, or in what the person wrote, that mean this
     * option. Checked in the order the options are listed. */
    cues: string[];
    /** The preparation that means this option. */
    preparation?: PreparationContext[];
    /** Recognised from evidence, but not offered as an answer. */
    hidden?: boolean;
  }>;
  /** Assumed, at MEDIUM confidence, when there's no evidence either way. For
   * foods that are nearly always one thing. Without it the food stays
   * unknown until someone answers. */
  assume?: string;
  /** The most of the food that could count, 0 to 1. */
  maxShare: number;
  /** Used only when the most it could be is too little to ask about: the
   * usual share, marked as an estimate. Null keeps it unknown. */
  usualShare: number | null;
  /** What the part that may count is, when it isn't the whole food. */
  partName?: string;
  partType: DiscretionaryType;
  /** Decide by how much of the energy is protein when nothing else settles
   * it (FOOD_QUALITY_CONFIG.highProteinEnergyShare). */
  proteinTest?: { high: string; low: string };
}

export const NOT_SURE_OPTION = { id: "not_sure", label: "Not sure" } as const;

const FRESHLY_MADE: AmbiguityOutcome = {
  category: "TRADITIONAL_PREPARATION",
  nova: 3,
  reason: "Made from ordinary ingredients.",
};
const FAST_FOOD: AmbiguityOutcome = {
  category: "DISCRETIONARY",
  nova: 4,
  type: "fast_food",
  reason: "A fast-food chain's version, which is usually highly processed.",
};
const READY_MADE: AmbiguityOutcome = {
  category: "DISCRETIONARY",
  nova: 4,
  type: "industrial_convenience",
  reason: "An industrially made, ready-to-eat version.",
};

const HOMEMADE_OPTION = { id: "homemade", label: "Homemade", outcome: FRESHLY_MADE, cues: [] as string[], preparation: ["homemade"] as PreparationContext[] };
const RESTAURANT_OPTION = {
  id: "local_restaurant",
  label: "Local restaurant",
  outcome: FRESHLY_MADE,
  cues: [] as string[],
  preparation: ["restaurant"] as PreparationContext[],
};
const CHAIN_OPTION = {
  id: "fast_food_chain",
  label: "Fast-food chain",
  outcome: FAST_FOOD,
  cues: [] as string[],
  preparation: ["fast_food_chain"] as PreparationContext[],
};
const PACKAGED_OPTION = {
  id: "ready_made",
  label: "Frozen or packaged",
  outcome: READY_MADE,
  cues: [] as string[],
  preparation: ["packaged"] as PreparationContext[],
  hidden: true,
};

export const AMBIGUITIES: AmbiguityRule[] = [
  {
    id: "pizza",
    match: ["pizza", "pizza slice", "margherita", "margherita pizza", "cheese pizza", "calzone"],
    question: "Was this pizza homemade, from a local restaurant or from a fast-food chain?",
    options: [
      CHAIN_OPTION,
      PACKAGED_OPTION,
      HOMEMADE_OPTION,
      { ...RESTAURANT_OPTION, cues: ["traditional", "authentic", "sourdough"] },
    ],
    maxShare: 1,
    usualShare: null,
    partType: "fast_food",
  },
  {
    id: "burger",
    match: ["burger", "cheese burger", "chicken burger", "beef burger", "veg burger", "veggie burger", "slider"],
    question: "Was this burger homemade, from a local restaurant or from a fast-food chain?",
    options: [
      CHAIN_OPTION,
      { ...PACKAGED_OPTION, cues: ["processed patty", "frozen patty"] },
      { ...HOMEMADE_OPTION, cues: ["fresh patty", "fresh ingredients"] },
      RESTAURANT_OPTION,
    ],
    maxShare: 1,
    usualShare: null,
    partType: "fast_food",
  },
  {
    id: "fried_chicken",
    match: ["fried chicken", "crispy chicken", "chicken wings", "wings", "chicken strips", "chicken tenders"],
    question: "Was this fried chicken homemade, from a local restaurant or from a fast-food chain?",
    options: [CHAIN_OPTION, PACKAGED_OPTION, HOMEMADE_OPTION, RESTAURANT_OPTION],
    maxShare: 1,
    usualShare: null,
    partType: "fast_food",
  },
  {
    id: "nuggets",
    match: ["nuggets", "chicken nuggets", "veg nuggets"],
    question: "Were these nuggets homemade or from a packet?",
    options: [
      CHAIN_OPTION,
      HOMEMADE_OPTION,
      { ...PACKAGED_OPTION, label: "From a packet", hidden: false },
    ],
    assume: "ready_made",
    maxShare: 1,
    usualShare: null,
    partType: "industrial_convenience",
  },
  {
    id: "sandwich",
    match: ["sandwich", "chicken sandwich", "veg sandwich", "cheese sandwich", "grilled cheese", "grilled sandwich", "club sandwich", "panini", "sub", "toastie"],
    question: "Was this sandwich freshly made or ready-made from a packet?",
    options: [
      { ...PACKAGED_OPTION, hidden: false, label: "From a packet" },
      { ...CHAIN_OPTION, hidden: true },
      { ...HOMEMADE_OPTION, label: "Freshly made" },
      { ...RESTAURANT_OPTION, hidden: true },
    ],
    assume: "homemade",
    maxShare: 1,
    usualShare: null,
    partType: "industrial_convenience",
  },
  {
    id: "wrap",
    match: ["wrap", "chicken wrap", "veg wrap", "roll", "kathi roll", "chicken roll", "paneer roll", "egg roll", "frankie"],
    question: "Was this wrap freshly made or ready-made from a packet?",
    options: [
      { ...PACKAGED_OPTION, hidden: false, label: "From a packet" },
      { ...CHAIN_OPTION, hidden: true },
      { ...HOMEMADE_OPTION, label: "Freshly made" },
      { ...RESTAURANT_OPTION, hidden: true },
    ],
    assume: "homemade",
    maxShare: 1,
    usualShare: null,
    partType: "industrial_convenience",
  },
  {
    id: "pasta",
    match: ["pasta", "spaghetti", "penne", "macaroni", "lasagna", "lasagne", "ravioli", "mac and cheese", "white sauce pasta", "red sauce pasta"],
    question: "Was this pasta made from scratch or from a ready-made packet?",
    options: [
      { ...PACKAGED_OPTION, hidden: false, label: "Ready-made packet" },
      { ...CHAIN_OPTION, hidden: true },
      { ...HOMEMADE_OPTION, label: "From scratch" },
      { ...RESTAURANT_OPTION, hidden: true },
    ],
    assume: "homemade",
    maxShare: 1,
    usualShare: null,
    partType: "industrial_convenience",
  },
  {
    id: "noodles",
    match: ["noodles", "ramen", "noodle soup", "masala noodles", "veg noodles", "chicken noodles", "egg noodles", "bowl of noodles"],
    question: "Were these noodles cooked fresh or from an instant packet?",
    options: [
      { ...PACKAGED_OPTION, hidden: false, label: "Instant packet", cues: ["instant", "cup", "maggi", "indomie", "yippee", "nissin", "top ramen", "samyang", "buldak"] },
      { ...HOMEMADE_OPTION, label: "Cooked fresh", cues: ["tonkotsu", "shoyu", "miso", "stirfry"] },
      { ...RESTAURANT_OPTION, hidden: true },
      { ...CHAIN_OPTION, hidden: true },
    ],
    maxShare: 1,
    usualShare: null,
    partType: "industrial_convenience",
  },
  {
    id: "yoghurt",
    match: ["yoghurt", "low fat yoghurt", "yoghurt bowl", "yoghurt parfait", "drinking yoghurt"],
    question: "Was this yoghurt plain or sweetened?",
    options: [
      { id: "plain", label: "Plain", cues: ["plain", "natural", "unsweetened", "no sugar", "zero sugar"], preparation: ["homemade"], outcome: { category: "WHOLE_FOOD", nova: 1, reason: "Plain yoghurt." } },
      {
        id: "sweetened",
        label: "Sweetened",
        cues: ["sweetened", "flavoured", "strawberry yoghurt", "mango yoghurt", "blueberry yoghurt", "vanilla yoghurt", "peach yoghurt", "honey", "parfait"],
        outcome: { category: "MIXED", nova: 4, type: "desserts_sweets", share: 0.35, partName: "Added sugar", reason: "The added sugar counts. The yoghurt doesn't." },
      },
    ],
    maxShare: 0.5,
    usualShare: 0.2,
    partName: "Possible added sugar",
    partType: "desserts_sweets",
  },
  {
    id: "coffee",
    match: [
      "coffee", "latte", "cafe latte", "cappuccino", "flat white", "macchiato", "cortado", "iced coffee", "iced latte", "cold coffee", "cold brew", "filter coffee",
      "milk coffee", "white coffee", "instant coffee", "kopi", "kopi c", "oat latte", "matcha latte",
    ],
    question: "Did your coffee contain added sugar or syrup?",
    options: [
      { id: "none", label: "No", cues: ["no sugar", "without sugar", "unsweetened", "sugar free", "black", "kosong"], outcome: { category: "WHOLE_FOOD", nova: 1, reason: "Coffee without added sugar." } },
      {
        id: "syrup",
        label: "Yes, syrup",
        cues: ["syrup", "caramel", "hazelnut", "vanilla", "condensed milk"],
        outcome: { category: "MIXED", nova: 4, type: "sugary_beverages", share: 0.45, partName: "Syrup", reason: "The syrup counts. The milk doesn't." },
      },
      {
        id: "sugar",
        label: "Yes, sugar",
        cues: ["with sugar", "added sugar", "sweetened", "sweet"],
        outcome: { category: "MIXED", nova: 3, type: "sugary_beverages", share: 0.3, partName: "Added sugar", reason: "The added sugar counts. The milk doesn't." },
      },
    ],
    maxShare: 0.5,
    usualShare: 0.25,
    partName: "Possible added sugar",
    partType: "sugary_beverages",
  },
  {
    id: "tea",
    match: ["tea", "chai", "masala chai", "masala tea", "ginger tea", "adrak chai", "milk chai", "karak chai", "teh tarik", "teh", "teh c", "doodh chai"],
    question: "Did your tea contain added sugar?",
    options: [
      { id: "none", label: "No", cues: ["no sugar", "without sugar", "unsweetened", "sugar free", "black", "green", "herbal", "kosong"], outcome: { category: "WHOLE_FOOD", nova: 1, reason: "Tea without added sugar." } },
      {
        id: "sugar",
        label: "Yes",
        cues: ["with sugar", "added sugar", "sweetened", "sweet", "tarik", "karak"],
        outcome: { category: "MIXED", nova: 3, type: "sugary_beverages", share: 0.35, partName: "Added sugar", reason: "The added sugar counts. The milk doesn't." },
      },
    ],
    maxShare: 0.5,
    usualShare: 0.3,
    partName: "Possible added sugar",
    partType: "sugary_beverages",
  },
  {
    id: "lassi",
    match: ["lassi", "sweet lassi", "mango lassi", "salted lassi", "punjabi lassi", "mango shake", "banana shake", "fruit shake"],
    question: "Was this drink sweetened with sugar?",
    options: [
      { id: "none", label: "No", cues: ["salted", "salty", "namkeen", "plain", "no sugar", "without sugar", "unsweetened"], outcome: { category: "WHOLE_FOOD", nova: 1, reason: "An unsweetened yoghurt or milk drink." } },
      {
        id: "sugar",
        label: "Yes",
        cues: ["sweet", "mango lassi", "with sugar", "added sugar", "sweetened", "punjabi"],
        outcome: { category: "MIXED", nova: 3, type: "sugary_beverages", share: 0.35, partName: "Added sugar", reason: "The added sugar counts. The milk or yoghurt doesn't." },
      },
    ],
    maxShare: 0.5,
    usualShare: 0.3,
    partName: "Possible added sugar",
    partType: "sugary_beverages",
  },
  {
    id: "cereal",
    match: ["cereal", "breakfast cereal", "corn flakes", "cornflakes", "granola", "granola bowl"],
    question: "Was this cereal plain or sweetened?",
    options: [
      { id: "plain", label: "Plain or low sugar", cues: ["plain", "unsweetened", "no sugar", "no added sugar", "low sugar", "high fibre", "wholegrain"], outcome: { category: "FUNCTIONAL_PROCESSED", nova: 4, reason: "A low-sugar cereal with useful fibre." } },
      { id: "sweetened", label: "Sweetened", cues: ["sweetened", "honey", "chocolate", "frosted", "sugar coated"], outcome: { category: "DISCRETIONARY", nova: 4, type: "packaged_snacks", reason: "A cereal with a lot of added sugar." } },
    ],
    maxShare: 1,
    usualShare: 0.5,
    partType: "packaged_snacks",
  },
  {
    id: "snack_bar",
    match: ["protein bar", "granola bar", "cereal bar", "energy bar", "nutrition bar", "snack bar", "muesli bar", "quest bar", "ritebite", "yoga bar"],
    question: "Was this bar mostly protein and low in sugar, or closer to a chocolate bar?",
    options: [
      { id: "high_protein", label: "High protein", cues: ["low sugar", "no added sugar"], outcome: { category: "FUNCTIONAL_PROCESSED", nova: 4, reason: "High in protein, so it doesn't count." } },
      { id: "sweet_bar", label: "More like a sweet", cues: ["chocolate coated", "candy"], outcome: { category: "DISCRETIONARY", nova: 4, type: "packaged_snacks", reason: "Mostly sugar and fat, with little protein for its calories." } },
    ],
    maxShare: 1,
    usualShare: null,
    partType: "packaged_snacks",
    proteinTest: { high: "high_protein", low: "sweet_bar" },
  },
];

/** For a food nothing else recognises. */
export const UNRECOGNISED_FOOD: AmbiguityRule = {
  id: "preparation",
  match: [],
  question: "Was this prepared from scratch or from a ready-made packet?",
  options: [
    { ...HOMEMADE_OPTION, label: "From scratch" },
    { ...RESTAURANT_OPTION, hidden: true },
    { ...PACKAGED_OPTION, label: "Ready-made packet", hidden: false },
    { id: "sweet_or_snack", label: "It's a sweet or snack", cues: [], outcome: { category: "DISCRETIONARY", nova: null, type: "other", reason: "Confirmed as a sweet or snack." } },
    { ...CHAIN_OPTION, hidden: true },
  ],
  maxShare: 1,
  usualShare: null,
  partType: "other",
};

/** Processed meats that count on their own when they top something freshly
 * made, as in "homemade pepperoni pizza". */
export const PROCESSED_TOPPINGS = ["pepperoni", "salami", "sausage", "processed meat", "luncheon meat", "hotdog"];

export function findAmbiguity(id: string): AmbiguityRule | null {
  if (id === UNRECOGNISED_FOOD.id) return UNRECOGNISED_FOOD;
  return AMBIGUITIES.find((a) => a.id === id) ?? null;
}

/** Confidence when an option is settled by each kind of evidence. */
export const EVIDENCE_CONFIDENCE: Record<"answer" | "said" | "name" | "model" | "assumed" | "nutrition", FoodQualityConfidence> = {
  answer: "HIGH",
  said: "HIGH",
  name: "MEDIUM",
  model: "MEDIUM",
  assumed: "MEDIUM",
  nutrition: "MEDIUM",
};
