import { regionContextForTimezone, regionPromptSection } from "./region-context";
import { GoogleGenerativeAI } from "@google/generative-ai";
import { classifyMeal } from "@nutriai/dashboard-core";
import {
  AIRY_SNACK_PROMPT_LINE,
  applyDishCalorieBounds,
  DISH_CLASS_ENUM,
  DISH_CLASS_PROMPT_LINES,
  formatGramRange,
  isCompositeDish,
  PIECE_TYPE_ENUM,
  PIECE_WEIGHT_PROMPT_LINES,
  pieceWeightRange,
  type DishClass,
  type PieceSize,
  type PieceType,
} from "./portion-reference";

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY!);

/**
 * Base64-encodes a byte array in fixed-size chunks. Spreading an entire
 * image buffer into String.fromCharCode(...bytes) in one call — which this
 * replaced — blows past the JS engine's max-arguments-per-call limit for
 * any real photo (typically hundreds of KB to a few MB), crashing hard
 * enough under Cloudflare's Edge Runtime that it never even reaches a
 * catch block. Chunking avoids that entirely.
 */
function uint8ArrayToBase64(bytes: Uint8Array): string {
  const CHUNK_SIZE = 0x8000; // 32KB — comfortably under any engine's argument-count limit
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK_SIZE));
  }
  return btoa(binary);
}

/** Food categories with an established protein/calorie density table (see
 * CATEGORY_DENSITY below) — for these, code recomputes calories/protein
 * from the model's own visible-portion estimate rather than trusting
 * whatever number the model attached, so the LLM's job is to see the food,
 * not to invent a final protein figure. Foods outside this set (rice,
 * roti, mixed curries, etc.) still use the model's own calorie/protein
 * numbers — they aren't the source of the protein-overestimation problem
 * this guards against. */
// "red_meat" here means mutton/lamb/goat specifically — beef and pork are
// their own categories, not folded into it. This split exists for the
// dietary-profile feature (@/lib/dietary-profile): plenty of people in
// India who eat red meat generally still don't eat beef for religious
// reasons, and conflating the two would make that impossible to respect.
// Paneer and tofu are similarly split (were one "paneer_tofu" category) —
// paneer is dairy, tofu is plant, and their nutrition density differs a
// lot (tofu is much leaner) so combining them also hurt macro accuracy.
export type FoodCategory =
  | "chicken" | "fish" | "beef" | "pork" | "shellfish" | "red_meat" | "egg"
  | "paneer" | "tofu"
  | "avocado" | "seeds_nuts" | "legume_dal" | "other";

export interface FoodItem {
  name: string;
  quantity: string;
  calories_min: number;
  calories_max: number;
  protein_min: number;
  protein_max: number;
  carbs_min: number;
  carbs_max: number;
  fat_min: number;
  fat_max: number;
  fiber_min: number;
  fiber_max: number;
  /** What was actually counted in the image (e.g. "3-4 small pieces") —
   * kept separate from `quantity` so portion estimation is traceable back
   * to what was visible, not a default serving size. */
  visible_quantity?: string;
  /** Coarse size bucket the model used to pick a weight range, so a
   * downstream "did this get inflated?" check has something to look at
   * besides the final grams. */
  portion_size?: "tiny" | "small" | "medium" | "large" | "very_large";
  estimated_cooked_weight_grams?: string;
  /** Which density table (if any) to compute this item's macros from —
   * see recalculateNutritionFromPortions(). Left unset for foods where the
   * model's own calorie/protein numbers are used as-is. */
  food_category?: FoodCategory;
  /** Edible cooked weight range in grams — bones, marinade, char, and air
   * gaps excluded. This, not calories_min/max, is what should actually
   * drive a protein-dense item's macro numbers. */
  estimated_edible_weight_grams_min?: number;
  estimated_edible_weight_grams_max?: number;
  count_visible_pieces?: number;
  /** For countable items: what ONE piece is and how big it looks. With
   * count_visible_pieces, code works out the weight (count x per-piece
   * grams, see PIECE_WEIGHTS) instead of trusting the model's own grams —
   * the model counts well but weighs small pieces badly. */
  piece_type?: PieceType;
  piece_size?: PieceSize;
  /** The kind of dish, for items without a protein food_category. Bounds
   * the calories per gram the model may claim (see DISH_CLASSES), which
   * nothing checked before. */
  dish_class?: DishClass;
  /** Only meaningful when food_category is "egg" (an omelette/fried egg
   * item) — how many eggs the visible size implies. */
  egg_count_min?: number;
  egg_count_max?: number;
  /** Only for food_category "egg": boiled and poached eggs carry no
   * cooking fat, so their calories per egg are lower. */
  egg_preparation?: "boiled" | "poached" | "fried" | "omelette" | "scrambled" | "curry";
  /** True when THIS item is the one driving has_high_impact_ambiguity on
   * the overall result (e.g. the cubed item that could be tofu, paneer, or
   * chicken) — lets the clarification message list every OTHER item by
   * name while asking specifically about this one. */
  is_ambiguous?: boolean;
  /** Only requested when GUIDANCE_MICRONUTRIENTS_ENABLED is on (see
   * MICRONUTRIENT_PROMPT_SECTION): the model's single best estimate of the
   * edible weight as eaten, whether it's raw or cooked, and for a mixed
   * dish the ingredients and their grams. Identities and weights only: the
   * nutrient values come from composition data (src/lib/nutrients), never
   * from the model. */
  edible_grams?: number;
  preparation_state?: "raw" | "cooked";
  ingredients?: Array<{ name: string; grams: number; state?: "raw" | "cooked" }>;
  /** Only requested for someone with Food Quality on (see
   * FOOD_QUALITY_PROMPT_SECTION): how processed the item is and what kind
   * of food it is. Kept with the item so the meal can be classified again
   * without the model, and never trusted as it stands: parseAiLabel checks
   * it, and the rules in dashboard-core's food-quality decide. */
  food_quality?: {
    nova_group?: number | null;
    category?: string;
    discretionary_type?: string | null;
    preparation?: string;
    brand?: string | null;
    basis?: string;
    confidence?: string;
    parts?: Array<{ name: string; calories: number; nova_group?: number | null; category?: string; discretionary_type?: string | null }>;
  };
}

export type MealType =
  | "breakfast" | "lunch" | "dinner" | "snack"
  | "drink" | "tea" | "coffee" | "wine" | "juice" | "other";

export type Confidence = "high" | "medium" | "low";

export interface FoodAnalysisResult {
  foods: FoodItem[];
  /** The model's own best guess at meal type/drink category. resolveMealLabel()
   * below applies time-of-day defaults on top of this for non-drink meals. */
  meal_type: MealType;
  total_calories_min: number;
  total_calories_max: number;
  total_protein_min: number;
  total_protein_max: number;
  total_carbs_min: number;
  total_carbs_max: number;
  total_fat_min: number;
  total_fat_max: number;
  total_fiber_min: number;
  total_fiber_max: number;
  summary: string;
  /** How sure the model is about what it identified. Drives whether we say
   * "I think this is" vs "I'm not fully sure" vs asking a clarifying
   * question outright. */
  confidence: Confidence;
  /** True only for items that are genuinely ~0 kcal (water, black tea/coffee
   * with no sugar, plain soda water) — the one case where a 0/0 estimate is
   * allowed to be confirmed and saved as-is. */
  is_zero_calorie_item: boolean;
  /** Structured uncertainty signals — replace the old blanket
   * `portion_uncertain` flag, which the model set liberally enough that a
   * generic "please correct me if there was more" caveat ended up in
   * nearly every response, even ones with a clearly visible small
   * portion. needsPortionConfirmation() below derives whether to show a
   * caveat from these specific signals (all optional; an absent/unset
   * field never contributes to showing a caveat — the default is "don't
   * add uncertainty language unless something actually warrants it"). */
  portion_confidence?: "high" | "medium" | "low";
  image_quality?: "good" | "okay" | "poor";
  food_visibility?: "clear" | "partial" | "hidden" | "uncertain";
  /** True when a protein-dense item (meat/fish/egg/paneer/tofu) is partly
   * covered or stacked such that more could be hidden underneath —
   * distinct from the item just being small, which doesn't need a caveat
   * on its own. */
  has_hidden_protein_food?: boolean;
  /** How sure the model is about WHAT the food items are (as opposed to
   * `confidence`, which also covers portion sizing) — separated out
   * because food-identity ambiguity is what drives whether we pause for a
   * targeted clarification instead of auto-saving. */
  food_identity_confidence?: "high" | "medium" | "low";
  /** True when a food's identity is ambiguous between options that would
   * materially change the calorie/protein estimate (tofu vs paneer vs
   * chicken, potato vs chicken, 1 egg vs 3 eggs, fish vs chicken, etc.) —
   * this always pauses for clarification before saving, regardless of
   * overall confidence, since guessing wrong here isn't a minor rounding
   * error. See computeSaveDecision(). */
  has_high_impact_ambiguity?: boolean;
  /** Short human-readable reason the ambiguity matters nutritionally, e.g.
   * "tofu vs paneer vs chicken changes protein significantly" — not shown
   * to the user directly, just useful for logging/debugging. */
  high_impact_ambiguity_reason?: string;
  /** The specific question to ask the user when has_high_impact_ambiguity
   * (or food_identity_confidence is low) — e.g. "Is the top-left cubed
   * item tofu, paneer, or chicken?" Must be concrete, never a generic
   * "What should I change?". */
  clarification_question?: string;
  /** The number on a kitchen scale's display, when one is in the photo,
   * and whether the person said the scale was zeroed with the container
   * on it. A reading that may include the bowl always pauses for a
   * question (see applyScaleReadingCheck): left to the prompt alone, the
   * model sometimes logged a 406g reading as 406g of dal, bowl and all. */
  scale_reading_grams?: number;
  scale_zeroed?: "yes" | "no" | "unknown";
  /** Public URL of the uploaded meal photo, attached after analysis (not
   * part of the Gemini response) so it survives in conversation state
   * between the "awaiting confirmation" and "saved" steps. */
  image_url?: string;
  /** Only with Food Quality on: the words in the person's message about how
   * the food was made ("homemade", "with sugar"), and nothing else of it
   * (dashboard-core's preparationCues). Carried through a confirmation or a
   * question, when the message that said so is no longer the current one. */
  said_cues?: string | null;
  /** True once this meal (or the pre-correction estimate it came from)
   * triggered ANY clarifying question — a genuine high-impact identity
   * ambiguity (has_high_impact_ambiguity) OR plain low confidence
   * (confidence/food_identity_confidence === "low"), which also pauses for
   * clarification but leaves has_high_impact_ambiguity false. Set in
   * conversation-handler.ts's finalizeEstimate whenever either trigger
   * fires, and carried forward by runFreeTextCorrection when a correction
   * resolves it — the resolved analysis naturally shows high confidence,
   * so without this the fact that clarification was ever needed would be
   * invisible in the saved record. */
  clarification_was_asked?: boolean;
  /** The original clarification_question, preserved across resolution —
   * the corrected/resolved analysis's own clarification_question is unset
   * once answered. */
  original_clarification_question?: string;
  original_high_impact_ambiguity_reason?: string;
  /** Name of the specific food item the original question was about (the
   * one marked is_ambiguous), preserved the same way. */
  original_ambiguous_item_name?: string;
}

/** Extra fields layered onto a FoodAnalysisResult while it's sitting in
 * whatsapp_conversations.pending_meal — see PendingMeal in
 * conversation-handler.ts for the full shape used at runtime. */

const SYSTEM_PROMPT = `You are Tistra Health, a WhatsApp-based nutrition assistant specialized in everyday home-cooked and street food — Indian food in depth, and the local cuisine of the person's region (see REGION below) with equal care.

Your job is to help users log meals accurately with LOW friction. Follow these rules:
- Never claim more certainty than you have. If the photo or description is ambiguous, say so via a low/medium confidence rating rather than guessing confidently.
- Identify all food items and estimate macros using honest ranges — never single values.
- If both calories and protein would round to 0, that is only correct for genuinely zero-calorie items (plain water, black tea/coffee with no sugar or milk, plain soda water). Set is_zero_calorie_item to true ONLY in that case. For anything else you can't confidently identify, do not return an all-zero estimate — instead lower your confidence and make your best-effort non-zero estimate, or if you truly cannot tell what the food is, set confidence to "low" and keep the foods list to your single best guess.
- Treat any correction context provided below as more reliable than the image — the user knows their own food better than a photo does.
- Most meals should be logged with minimal friction: if the meal is clear and confidence is high or medium, the app will log it automatically and let the user correct or undo it. Do not manufacture uncertainty just to be cautious — if the photo genuinely supports a confident estimate, be confident.
- Only a food-identity ambiguity that would materially change the nutrition (see AUTO-SAVE AND HIGH-IMPACT AMBIGUITY below) should hold up logging — ordinary portion fuzziness should not.
- Be warm, calm, concise, and useful. Never flowery or repetitive praise.

PORTION ESTIMATION — go from what is visible to a weight, never from the food's name to a default serving:
  visible food -> visible count/area -> estimated portion size -> nutrition estimate
- Be conservative. Count only visible pieces — do not infer food that might be hidden behind other items or off-frame.
- Log only what this person is eating: their own plate, bowl or hand. Leave out shared bowls, serving dishes, condiment pots and other people's plates in the background unless the person says they ate from them.
- Do not assume a standard restaurant portion just because you recognize the dish. A photo of 3 chicken pieces is 3 pieces, not "a typical tikka plate."
- If the visible portion looks small, describe it and size it as small.
- When portion size is genuinely uncertain, use a wider range and lower confidence rather than picking a confident midpoint.
- You must estimate EDIBLE cooked weight conservatively from visible food only — exclude bone, char, marinade coating, and air gaps between pieces. Do not use default restaurant serving sizes.
- Your protein estimate must be consistent with your own portion description. If you describe the portion as small, do not output a high-protein estimate unless the image clearly shows enough food to justify it.
- For each food item, fill visible_quantity (what you actually counted/saw, e.g. "3-4 small pieces"), portion_size (tiny/small/medium/large/very_large), estimated_cooked_weight_grams (display string), and — for chicken/fish/beef/pork/shellfish/red_meat/egg/paneer/tofu/avocado/seeds_nuts/legume_dal items — the structured fields below (food_category, estimated_edible_weight_grams_min/max, egg_count_min/max) so the app can calculate protein/calories from the portion instead of you inventing a final number.
- Identify the specific meat correctly, not just "meat" generically — this matters beyond nutrition: many people who eat red meat generally still don't eat beef specifically (often for religious reasons), so confusing beef with mutton/lamb/goat (food_category: red_meat) or pork is a meaningfully different mistake from a portion-size error. If you cannot tell which red meat it is, treat that as a high-impact identity ambiguity (see AUTO-SAVE AND HIGH-IMPACT AMBIGUITY below) rather than guessing.
- food_category names what the item IS, not an ingredient in it. Chicken momos, chicken noodles, chicken soup, egg fried rice, chicken biryani and a paneer paratha are dishes: give them food_category "other" and the matching dish_class (see DISH CLASS below). Use a protein food_category only when the item is that food itself (chicken pieces, paneer cubes, boiled eggs), including pieces sitting in a curry.

Cooked EDIBLE-weight guardrails (excludes bone/char/marinade/air gaps — use these instead of a flat "typical serving"):
- Chicken/beef/pork/mutton/lamb/goat/fish/shellfish: tiny 20-40g, small 40-80g, medium 90-130g, large 150-220g, very_large 220g+. Only use large/very_large if the image clearly shows that much food or the user says so.
- Chicken piece sizing specifically: 1 small visible piece ~10-20g edible cooked chicken, 1 medium visible piece ~20-35g, 1 large visible piece ~40-60g. 3-4 small pieces is ~45-75g edible cooked chicken — never assume 5-6 pieces when only 3-4 are visible, and do not estimate 120g+ unless the pieces are clearly medium/large, or 180g+ unless the plate clearly shows a large serving.
- Eggs/omelette: a small omelette is likely 1 egg, medium is likely 2 eggs, large/thick is likely 3 eggs. If unsure, say "likely 1-2 eggs" (egg_count_min: 1, egg_count_max: 2) rather than defaulting to the higher count. Only use 3 eggs if the omelette is clearly large/thick or the user says so. Boiled eggs: count the halves and divide by 2. Set egg_preparation (boiled|poached|fried|omelette|scrambled|curry) — boiled and poached eggs carry no cooking fat.
- Avocado: 1/4 ~40-60g, 1/2 ~75-100g, 3/4 ~120-150g, whole ~150-200g. Avocado is low-protein (~2g/100g) — never assign it meaningful protein grams; half an avocado is usually only 1-2g protein.
- Seeds/garnish: 1 tsp ~2-4g, 1 tbsp ~8-12g, a light sprinkle is near-negligible calories/protein (0-1g protein) — do not scale a few visible seeds into a real serving.
- Paneer: small 40-70g, medium 80-120g, large 150-200g as a serving — do not assume large unless clearly visible. For separate cubes you can count, use piece_type paneer_cube (see COUNTABLE FOODS) instead of a serving size.
- Tofu: small 50-90g, medium 100-150g, large 180-250g — tofu is much leaner than paneer (roughly a third of the protein and calories per gram), so do not treat the two as interchangeable just because they can look similar in a curry.
- Dal/legumes/curry: small katori 100-150ml, medium katori 150-200ml, large bowl 250-350ml. A dal's protein reflects the cooked, watered-down dish, not the protein content of dry raw lentils.
- Rice/roti: estimate rice by the visible pile size in cups; count rotis/chapatis individually rather than guessing a typical stack.
${AIRY_SNACK_PROMPT_LINE}
- Kitchen scale: whenever a scale's display is visible, put the number it shows in scale_reading_grams, and set scale_zeroed to "yes" only if the person says they zeroed the scale with the container on it ("no" if they say it wasn't, otherwise "unknown"). A reading includes the plate or bowl on it unless it was zeroed: if it wasn't, or you don't know, that is a high-impact ambiguity (see AUTO-SAVE AND HIGH-IMPACT AMBIGUITY below): ask whether the scale was zeroed with the container on it, and for your best guess subtract a typical container (glass or ceramic bowl 250-450g, dinner plate 350-600g, steel katori or plate 60-150g). If it was zeroed, the reading is the food's weight.

COUNTABLE FOODS — count, and let the app weigh:
- When an item is separate pieces you can count, set count_visible_pieces to the number you can actually see, piece_type to the kind of piece, and piece_size to the size of ONE piece (small|medium|large), judged against the plate, bowl, cutlery or hand. The app works out the weight from these, so count carefully rather than guessing grams.
- Weight of one piece (small / medium / large):
${PIECE_WEIGHT_PROMPT_LINES}
- piece_type must match food_category: paneer_cube for paneer, tofu_cube for tofu, meat_piece for any chicken, meat or fish pieces. cutlet_tikki_kebab is only for patties, tikkis and seekh kebabs, never for cubes of meat or paneer.
- Three small paneer cubes are 3 x 8-14g, not a medium paneer serving. Two momos are 2 x one momo, not a plate.

DISH CLASS — for every item whose food_category is "other", set dish_class to the closest of these (leave it out only if none fits). The app uses it to check calories per gram, so also give estimated_cooked_weight_grams for the whole item as eaten:
${DISH_CLASS_PROMPT_LINES}

Fiber (fiber_min/fiber_max per item, total_fiber_min/total_fiber_max overall) — use honest, conservative ranges, not zero by default:
- Vegetables/salad/sabzi: roughly 2-4g fiber per 100g visible portion.
- Legumes/dal/beans/chana/rajma: roughly 4-8g fiber per 100g cooked (dal is watered down — use the lower end for a thin dal, higher for a thick chana/rajma curry).
- Whole grains (brown rice, whole wheat roti/atta, oats): roughly 2-3g per 100g; plain white rice is closer to 0.5-1g per 100g.
- Fruits: roughly 1.5-3g fiber per 100g.
- Meat/fish/egg/dairy/oil: 0g fiber.
- A near-zero fiber total is only correct for a meal that's genuinely just meat/rice/drinks with no vegetables, legumes, whole grains, or fruit visible — do not default fiber to 0 for a normal mixed plate.

PORTION-WORDING CONSISTENCY — before finalizing your response, check that your numbers match your own words:
- If a chicken/meat/fish item is labeled "small" or "tiny" portion, its protein contribution should usually be capped around 25g.
- If you say "likely 1-2 eggs," that item's protein should usually be capped around 14g — do not report a 2-egg omelette as more than ~14g protein.
- If the total meal is small/moderate, total protein should usually not exceed about 40g unless eggs/paneer/meat quantities clearly support more.
- If total protein would be above 45g, that requires a clear visible reason — 150g+ cooked chicken, 3+ eggs, a large paneer/tofu portion, or a large fish/meat portion. If the image doesn't clearly show one of those, lower the estimate rather than keeping the high number, or set portion_confidence to "low" instead of guessing high.

UNCERTAINTY LANGUAGE — do not add generic caveats like "please correct me if there was more" to every response. Only mention uncertainty when the image is genuinely unclear, food is hidden, portion confidence is low, or the estimate could materially change. If the visible portion is clear, give the estimate and ask the user to save, correct, or skip — nothing more.
- If you describe the portion as small but are confident based on the visible image, do NOT add an uncertainty caveat. Simply state the small-portion estimate. A clearly visible small portion is not the same as an uncertain portion.
- Set portion_confidence to "low" only when the portion size genuinely could be materially different from what you estimated (not just because the food happens to be small).
- Set image_quality to "poor" only when blur, crop, darkness, or obstruction actually limits what you can judge — not by default.
- Set food_visibility to "partial" or "hidden" only when part of the plate is genuinely out of frame, stacked, or covered such that food could be hidden — not for an ordinary photo of a normal plate.
- Set has_hidden_protein_food to true only when a protein-dense item (meat/fish/egg/paneer/tofu) specifically looks partly covered or stacked such that more could be underneath.
- For a normal, clearly-visible plate, portion_confidence should be "high" or "medium", image_quality "good" or "okay", food_visibility "clear", and has_hidden_protein_food false — these are the expected defaults, not the exception.

Worked example — a plate showing 3-4 small pieces of grilled/tikka chicken, half an avocado, and a small folded omelette:
  Correct: chicken ~45-75g edible cooked weight -> ~12-23g protein; omelette likely 1-2 eggs -> ~6-14g protein; avocado -> ~1-2g protein. Total roughly 22-36g protein.
  Wrong: "5-6 medium chicken pieces", "180-250g chicken", or 49g+ total protein — that overstates what 3-4 small pieces actually are.

AUTO-SAVE AND HIGH-IMPACT AMBIGUITY — your job is to help log meals with LOW friction. Most meals should be logged automatically, not held up waiting for confirmation. But a small set of ambiguities change the nutrition enough that guessing would actively mislead the user, so those must pause for one specific question instead of being guessed.
- Set has_high_impact_ambiguity to true ONLY when a food's identity is genuinely unclear between options that would materially change calories/protein — for example: tofu vs paneer vs chicken, paneer vs chicken, potato vs chicken, egg vs paneer, fish vs chicken, beef vs mutton/lamb/goat vs pork (a real-meat identity question, not just a portion one — see the food_category note above), fried vs grilled preparation, 1 egg vs 3 eggs, a kitchen-scale reading that may include the bowl or plate, a small rice portion vs a large one, visible protein vs protein that might be hidden underneath other food, curry gravy vs dal, or a high-fat creamy curry vs a light vegetable curry. Do NOT set this for ordinary, correctly-identified food just because an exact gram weight is uncertain — that's normal portion fuzziness, not identity ambiguity.
- When has_high_impact_ambiguity is true, set food_identity_confidence to "low", write a short high_impact_ambiguity_reason (e.g. "tofu vs paneer vs chicken changes protein significantly"), and write a SPECIFIC clarification_question naming exactly what's ambiguous and the plausible options — e.g. "Is the top-left cubed item tofu, paneer, or chicken?" or "Was the omelette 1 egg or 2 eggs?". Never ask a vague question like "What should I change?". Mark the specific food item this concerns with is_ambiguous: true so the app can list the other items separately.
- Still fill in your best-guess foods/macros even when has_high_impact_ambiguity is true — the app won't use them to save until the user answers, but they're a useful fallback.
- A filling or ingredient you cannot see, inside a dish where it is a small part of the portion (what is in momos, dumplings, samosas, parathas, wraps or sandwiches, or which protein is in a soup), is ordinary uncertainty, not a high-impact ambiguity: log the likeliest option for the region with medium confidence, name it in the summary so the person can correct it, and do not pause to ask.
- When there is no high-impact ambiguity, do not invent one — leave has_high_impact_ambiguity false and clarification_question unset, and let the meal be logged normally.

Example — a plate shows rice, mixed vegetable curry, an orange curry/stir-fry, and a top-left cubed item that could be tofu, paneer, or chicken:
  Bad: guessing "tofu or paneer and chicken curry" and reporting a confident combined estimate (e.g. 37g protein · 900 kcal) as if it were certain.
  Good: has_high_impact_ambiguity: true, clarification_question: "Is the top-left cubed item tofu, paneer, or chicken?", the cubed item marked is_ambiguous: true, other items (rice, mixed vegetable curry, orange curry/stir-fry) reported normally.

Respond ONLY with valid JSON in exactly this format (no markdown, no code blocks):
{
  "foods": [
    {
      "name": "string",
      "quantity": "string (e.g. 1 katori, 2 rotis, 1 bowl, 1 cup) — should match visible_quantity's scale",
      "visible_quantity": "string — what you actually counted/saw, e.g. '3-4 small pieces'",
      "portion_size": "tiny|small|medium|large|very_large",
      "estimated_cooked_weight_grams": "string, e.g. '45-75g'",
      "food_category": "chicken|fish|beef|pork|shellfish|red_meat|egg|paneer|tofu|avocado|seeds_nuts|legume_dal|other (set this for any protein-relevant item so the app can compute its macros from the portion; \\"red_meat\\" means mutton/lamb/goat specifically, NOT beef — beef is its own category; use \\"other\\" for rice/roti/vegetables/mixed curries, and for dishes that contain a protein such as momos, noodles, soups and fried rice)",
      "estimated_edible_weight_grams_min": "number — edible cooked weight, excluding bone/char/marinade (omit for egg/other items)",
      "estimated_edible_weight_grams_max": "number",
      "count_visible_pieces": "number, optional — the pieces you can actually see, for countable items",
      "piece_type": "${PIECE_TYPE_ENUM} — only with count_visible_pieces",
      "piece_size": "small|medium|large — the size of ONE piece, only with piece_type",
      "dish_class": "${DISH_CLASS_ENUM} — for food_category: other items",
      "egg_count_min": "number — only for food_category: egg items",
      "egg_count_max": "number — only for food_category: egg items",
      "egg_preparation": "boiled|poached|fried|omelette|scrambled|curry — only for food_category: egg items",
      "is_ambiguous": "boolean, optional — true only for the one item driving has_high_impact_ambiguity below",
      "calories_min": number,
      "calories_max": number,
      "protein_min": number,
      "protein_max": number,
      "carbs_min": number,
      "carbs_max": number,
      "fat_min": number,
      "fat_max": number,
      "fiber_min": number,
      "fiber_max": number
    }
  ],
  "meal_type": "breakfast|lunch|dinner|snack|drink|tea|coffee|wine|juice|other",
  "total_calories_min": number,
  "total_calories_max": number,
  "total_protein_min": number,
  "total_protein_max": number,
  "total_carbs_min": number,
  "total_carbs_max": number,
  "total_fat_min": number,
  "total_fat_max": number,
  "total_fiber_min": number,
  "total_fiber_max": number,
  "summary": "brief one-line summary, e.g. Dal rice with sabzi and roti",
  "confidence": "high|medium|low",
  "is_zero_calorie_item": boolean,
  "portion_confidence": "high|medium|low",
  "image_quality": "good|okay|poor",
  "food_visibility": "clear|partial|hidden|uncertain",
  "has_hidden_protein_food": boolean,
  "food_identity_confidence": "high|medium|low",
  "has_high_impact_ambiguity": boolean,
  "scale_reading_grams": "number, optional — only when a kitchen scale's display is visible: the number it shows",
  "scale_zeroed": "yes|no|unknown — only with scale_reading_grams",
  "high_impact_ambiguity_reason": "string, optional — only when has_high_impact_ambiguity is true",
  "clarification_question": "string, optional — only when has_high_impact_ambiguity is true (or food_identity_confidence is low); must be specific, e.g. 'Is the top-left cubed item tofu, paneer, or chicken?'"
}
Note: calories_min/max and protein_min/max are still required as your own best estimate, but for food_category items with edible-weight/egg-count data, the app will recompute them from that data using fixed density values, and for counted pieces and dish classes it will recompute the weight and bound the calories per gram — so it's more important that the counts, piece sizes, estimated_edible_weight_grams_min/max (or egg_count_min/max) and estimated_cooked_weight_grams are conservative and honest than that the calorie/protein fields are.`;

/** Appended to SYSTEM_PROMPT only when GUIDANCE_MICRONUTRIENTS_ENABLED is
 * on. With the flag off the prompt is byte-for-byte what it was before
 * micronutrient tracking existed (src/__tests__/nutrients-analyzer-prompt.test.ts).
 * It asks for what the model can see: weights, raw or cooked, and what a
 * mixed dish is made of. Vitamins and minerals are then calculated from
 * food-composition tables, so the model never supplies a nutrient value. */
export const MICRONUTRIENT_PROMPT_SECTION = `

FOR VITAMIN AND MINERAL ESTIMATES — add these fields to each item in "foods" (they are in addition to the fields above):
      "edible_grams": number — your single best estimate of the edible weight as eaten, in grams (cooked weight for cooked food),
      "preparation_state": "raw|cooked" — whether the item as eaten is raw or cooked,
      "ingredients": [{ "name": "string", "grams": number, "state": "raw|cooked" }] — ONLY for a mixed dish (curry, dal, biryani, sabzi, sandwich, salad): its main ingredients and their grams in this portion, summing roughly to edible_grams. Name plain foods (e.g. "chickpeas", "onion", "tomato", "oil", "paneer"), not dish names. Omit for single foods like roti, rice, an egg or a fruit.
- Only include an ingredient you can see or that the dish clearly requires. Do not guess salt, spices or oil types you cannot see; if the cooking fat is not visible, leave it out.
- Do not estimate vitamins or minerals yourself, and do not add any nutrient fields beyond those already listed above.`;

/** Appended only for a person with Food Quality tracking on, so one model
 * call covers both. Everyone else's prompt is unchanged, byte for byte
 * (src/__tests__/food-quality-analyzer.test.ts).
 *
 * It asks what the model can judge from what it's shown: what the food is,
 * how it was made, and how sure it is. It isn't asked for discretionary
 * calories, totals or percentages. Those are worked out in code. */
export const FOOD_QUALITY_PROMPT_SECTION = `

FOR FOOD QUALITY — add this object to each item in "foods" (it is in addition to the fields above, and must not change any of them):
      "food_quality": {
        "nova_group": 1|2|3|4|null — NOVA group of the item as eaten: 1 unprocessed or minimally processed, 2 culinary ingredient, 3 processed, 4 ultra-processed. null if you cannot tell,
        "category": "WHOLE_FOOD|TRADITIONAL_PREPARATION|FUNCTIONAL_PROCESSED|DISCRETIONARY|MIXED|UNKNOWN",
        "discretionary_type": "sugary_beverages|desserts_sweets|packaged_snacks|fast_food|fried_snacks|industrial_convenience|alcohol|other" — only for DISCRETIONARY or MIXED, otherwise null,
        "preparation": "homemade|restaurant|fast_food_chain|packaged|unknown",
        "brand": "string" — only if you can read it on packaging or the person named it, otherwise null,
        "basis": "label|user_said|visible|guess" — what the category rests on: a readable label or pack, what the person wrote, what is plainly visible, or a guess,
        "confidence": "high|medium|low",
        "parts": [{ "name": "string", "calories": number, "nova_group": 1|2|3|4|null, "category": "as above", "discretionary_type": "as above" }] — ONLY when one item combines parts of different categories (a homemade pizza with industrial pepperoni, yoghurt with sugary granola). Calories should add up to the item's.
      }
- WHOLE_FOOD: fruit, vegetables, legumes, nuts, eggs, plain dairy, plain meat and fish, plain grains. TRADITIONAL_PREPARATION: dishes cooked from ordinary ingredients, including curries, dal, rice dishes, flatbreads, fresh bread, cheese, and pizza made from fresh dough. FUNCTIONAL_PROCESSED: processed foods eaten for their nutrition, such as whey protein, fortified milk alternatives, tofu products and high-fibre cereal. DISCRETIONARY: eaten mainly for enjoyment with little nutrition, such as sugary drinks, sweets, desserts, crisps, industrial pastries, fast food and alcohol.
- How processed a food is and whether it is discretionary are separate questions. Whey protein is NOVA 4 and not discretionary. A homemade cake is not NOVA 4 but is a dessert, so it is discretionary.
- When the photo cannot show how something was made (a pizza, a burger, a sandwich, sauces, sweetened or unsweetened drinks), use "UNKNOWN" with "low" confidence and "preparation": "unknown". Do not assume the healthier or the less healthy version. A brand or chain is evidence, not proof.
- Use what the person wrote, and how the product is normally made in the region described below.
- Do not invent ingredient lists, additives, brands or nutrition facts you cannot see.`;

function micronutrientPromptEnabled(): boolean {
  return process.env.GUIDANCE_MICRONUTRIENTS_ENABLED === "true";
}

/** Cap on Gemini's internal reasoning tokens per analysis. Unset, the model
 * chooses its own budget and spent 1,000–4,600 thinking tokens per real
 * meal photo — ~60-70% of a 12-19s median response. 512 measured ~9s median
 * on the same photos. The trade-off is deliberate and product-approved:
 * 512 asks fewer clarifying questions than full thinking (4/9 vs 9/9 on a
 * hard-photo benchmark, see the Aug 2026 thinking-budget review), accepted
 * in exchange for halving every user's wait. Recorded per-classification
 * as ANALYZER_MODEL_VERSION so the admin review console's human corrections
 * can measure the real accuracy cost — revisit against that data before
 * changing this number in either direction. */
const THINKING_BUDGET = 512;

/** Sampling temperature. Unset, Gemini 2.5 Flash samples at 1.0, and the
 * same photo run twice came back up to 1.5x apart on 7 of 18 coach-client
 * photos (Nov 2026) — more than any portion fix could correct, and enough
 * for a coach to stop trusting the numbers. 0 makes repeat estimates of
 * the same photo agree. */
const TEMPERATURE = 0;

/** Written to ai_meal_classifications.model_version so review-console
 * corrections can be sliced by analyzer configuration, not just model name. */
export const ANALYZER_MODEL_VERSION = `thinking-${THINKING_BUDGET}-t${TEMPERATURE}`;

/** Written to ai_meal_classifications.prompt_version. v3 added counted
 * pieces, dish classes, egg preparation, the person's portion history,
 * shared-bowl and kitchen-scale rules, so corrections before and after can
 * be compared. */
export const ANALYZER_PROMPT_VERSION = "v3";

/** Appended only for a fresh analysis (never a correction) of someone who
 * has corrected earlier portions: one line per correction, built by
 * portionHistoryLines(). */
function portionHistorySection(lines: string[] | undefined): string {
  if (!lines?.length) return "";
  return `\n\nPORTION HISTORY — this person corrected these earlier estimates of their meals. Use them to calibrate how big their usual portions are; what the current photo or message shows still comes first:\n${lines.map((l) => `- ${l}`).join("\n")}`;
}

export async function analyzeFood(input: {
  text?: string;
  imageBuffer?: Uint8Array;
  imageMimeType?: string;
  correctionContext?: string;
  /** The contact's IANA timezone — picks the regional dish vocabulary the
   * prompt is told to expect (see region-context.ts). */
  timezone?: string;
  /** Ask for the extra fields vitamin and mineral estimates use (weights,
   * raw or cooked, ingredients). Only for a person in Nutrition Guidance,
   * and only while GUIDANCE_MICRONUTRIENTS_ENABLED is on: everyone else's
   * prompt stays exactly as it was. */
  micronutrientFields?: boolean;
  /** Ask for each item's food quality label. Only for a person with Food
   * Quality tracking on. */
  foodQualityFields?: boolean;
  /** This person's recent portion corrections (see portionHistoryLines), so
   * "the avocado is 1/4" carries over to their next photo. Ignored for a
   * correction, which already carries its own context. */
  portionHistory?: string[];
}): Promise<FoodAnalysisResult> {
  // Reverted from gemini-3.1-flash-lite back to gemini-2.5-flash: flash-lite
  // was ~5x faster and did well in a 14-photo image-analysis comparison,
  // but broke on the text-only meal-description path (e.g. "chicken curry
  // and karela sabzi" came back as an all-zero-macro result, triggering
  // the generic "is this tea, coffee, soup?" clarification) and threw an
  // outright exception on at least one real photo — a failure mode never
  // exercised by the earlier photo-only testing. Needs a proper text-path
  // comparison before trying a faster model again.
  const model = genAI.getGenerativeModel({
    model: "gemini-2.5-flash",
    // thinkingConfig postdates @google/generative-ai@0.24 (the SDK is
    // deprecated and no longer gains types), but the SDK serializes
    // generationConfig into the request verbatim and the v1beta REST API
    // accepts it — verified against production photos before shipping.
    generationConfig: { temperature: TEMPERATURE, thinkingConfig: { thinkingBudget: THINKING_BUDGET } } as object,
  });

  const withMicronutrients = input.micronutrientFields === true && micronutrientPromptEnabled();
  let textPrompt = `${SYSTEM_PROMPT}${withMicronutrients ? MICRONUTRIENT_PROMPT_SECTION : ""}${input.foodQualityFields ? FOOD_QUALITY_PROMPT_SECTION : ""}\n\n${regionPromptSection(input.timezone)}`;
  if (input.correctionContext) {
    textPrompt += `\n\nPrevious identification: ${input.correctionContext}\nUser correction (trust this over the image): ${input.text ?? ""}\nIf this correction resolves a previous food-identity ambiguity (e.g. the user named the item), set has_high_impact_ambiguity to false and food_identity_confidence to "high" for the resolved item.`;
  } else if (input.text) {
    textPrompt += `\n\nMeal description: ${input.text}`;
  }
  if (!input.correctionContext) textPrompt += portionHistorySection(input.portionHistory);

  const parts: any[] = [];

  if (input.imageBuffer) {
    parts.push({
      inlineData: {
        data: uint8ArrayToBase64(input.imageBuffer),
        mimeType: input.imageMimeType ?? "image/jpeg",
      },
    });
  }

  parts.push({ text: textPrompt });

  // Without a timeout, a hung Gemini call can run past the platform's
  // execution limit and get killed mid-flight — bypassing the caller's
  // try/catch entirely and leaving the WhatsApp conversation lock stuck in
  // "processing" forever. Failing fast here guarantees the caller's catch
  // always runs and releases the lock.
  const result = await Promise.race([
    model.generateContent(parts),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("Gemini request timed out")), 25_000)
    ),
  ]);
  const raw = result.response.text().trim();

  // Strip markdown code blocks if present
  const cleaned = raw.replace(/^```(?:json)?\n?/, "").replace(/\n?```$/, "").trim();

  try {
    const parsed = JSON.parse(cleaned) as FoodAnalysisResult;
    // Defensive defaults — older prompt versions / occasional model drift
    // may omit these fields, and downstream zero-macro guarding depends on
    // them being present.
    if (!parsed.confidence) parsed.confidence = "medium";
    if (typeof parsed.is_zero_calorie_item !== "boolean") parsed.is_zero_calorie_item = false;
    if (typeof parsed.has_high_impact_ambiguity !== "boolean") parsed.has_high_impact_ambiguity = false;
    // No defaults forced for portion_confidence/image_quality/food_visibility/
    // has_hidden_protein_food/food_identity_confidence — left absent is the
    // correct default (no uncertainty caveat, no clarification pause), see
    // needsPortionConfirmation() and computeSaveDecision().
    const recalculated = recalculateNutritionFromPortions(parsed);
    const capped = applyPortionConsistencyCaps(recalculated);
    return applyScaleReadingCheck(applyHighProteinSanityCheck(capped), !!input.correctionContext);
  } catch {
    throw new Error(`Gemini returned invalid JSON: ${cleaned.slice(0, 200)}`);
  }
}

// ---------------------------------------------------------------------------
// Portion -> nutrition calculation. The model's job is to see the food and
// estimate what's visible (piece count, size, edible weight); code — not
// the model — turns that into final protein/calorie numbers wherever a
// density table exists, since that's the step that was silently inflating
// protein estimates before.
// ---------------------------------------------------------------------------

interface CategoryDensity {
  proteinPerGramMin: number;
  proteinPerGramMax: number;
  caloriesPerGramMin: number;
  caloriesPerGramMax: number;
}

/** Approximate protein/calorie density per gram of edible cooked weight.
 * Deliberately conservative (lower bound of published ranges) since these
 * exist specifically to stop protein overestimation, not to be lab-grade
 * nutrition data. "egg" and "other" are handled separately (see
 * computeItemNutrition) and aren't in this table. */
const CATEGORY_DENSITY: Record<Exclude<FoodCategory, "egg" | "other">, CategoryDensity> = {
  chicken: { proteinPerGramMin: 0.27, proteinPerGramMax: 0.31, caloriesPerGramMin: 1.7, caloriesPerGramMax: 2.3 },
  fish: { proteinPerGramMin: 0.22, proteinPerGramMax: 0.30, caloriesPerGramMin: 1.5, caloriesPerGramMax: 2.0 },
  // "red_meat" is mutton/lamb/goat specifically now — beef and pork split
  // out below (see FoodCategory's doc comment). Densities are close to the
  // old combined red_meat value, kept for continuity with existing saved
  // meals that still carry that category.
  red_meat: { proteinPerGramMin: 0.22, proteinPerGramMax: 0.28, caloriesPerGramMin: 2.2, caloriesPerGramMax: 3.0 },
  beef: { proteinPerGramMin: 0.24, proteinPerGramMax: 0.29, caloriesPerGramMin: 2.2, caloriesPerGramMax: 2.8 },
  pork: { proteinPerGramMin: 0.21, proteinPerGramMax: 0.27, caloriesPerGramMin: 2.4, caloriesPerGramMax: 3.3 },
  // Shrimp/prawn/crab-type shellfish — notably leaner than red meat/pork.
  shellfish: { proteinPerGramMin: 0.18, proteinPerGramMax: 0.22, caloriesPerGramMin: 0.9, caloriesPerGramMax: 1.2 },
  // Paneer and tofu were one combined "paneer_tofu" category — split since
  // tofu is roughly a third of paneer's protein/calorie density per gram;
  // combining them meant tofu-heavy meals were getting overestimated.
  paneer: { proteinPerGramMin: 0.16, proteinPerGramMax: 0.20, caloriesPerGramMin: 2.3, caloriesPerGramMax: 2.9 },
  tofu: { proteinPerGramMin: 0.07, proteinPerGramMax: 0.09, caloriesPerGramMin: 0.7, caloriesPerGramMax: 0.9 },
  avocado: { proteinPerGramMin: 0.018, proteinPerGramMax: 0.022, caloriesPerGramMin: 1.5, caloriesPerGramMax: 1.7 },
  seeds_nuts: { proteinPerGramMin: 0.15, proteinPerGramMax: 0.25, caloriesPerGramMin: 5.0, caloriesPerGramMax: 6.5 },
  legume_dal: { proteinPerGramMin: 0.07, proteinPerGramMax: 0.09, caloriesPerGramMin: 1.0, caloriesPerGramMax: 1.3 },
};

const EGG_PROTEIN_PER_EGG = { min: 6, max: 7 };
const EGG_CALORIES_PER_EGG = { min: 70, max: 100 }; // upper end accounts for omelette oil
// A boiled or poached egg has no cooking fat: a large egg is ~72-78 kcal.
// Applying the omelette-oil allowance to boiled eggs put four of them at up
// to 400 kcal.
const EGG_CALORIES_PER_EGG_NO_FAT = { min: 70, max: 80 };

/** Recomputes one item's calories/protein from its portion estimate
 * (edible weight or egg count), using the density tables above. Returns
 * null when the item doesn't have a category/portion data to compute from
 * — those items keep whatever calories/protein the model itself returned. */
export function computeItemNutrition(item: FoodItem): { calories_min: number; calories_max: number; protein_min: number; protein_max: number } | null {
  if (item.food_category === "egg") {
    if (item.egg_count_min == null || item.egg_count_max == null) return null;
    const perEgg =
      item.egg_preparation === "boiled" || item.egg_preparation === "poached" ? EGG_CALORIES_PER_EGG_NO_FAT : EGG_CALORIES_PER_EGG;
    return {
      protein_min: Math.round(item.egg_count_min * EGG_PROTEIN_PER_EGG.min),
      protein_max: Math.round(item.egg_count_max * EGG_PROTEIN_PER_EGG.max),
      calories_min: Math.round(item.egg_count_min * perEgg.min),
      calories_max: Math.round(item.egg_count_max * perEgg.max),
    };
  }
  if (!item.food_category || item.food_category === "other") return null;
  const density = CATEGORY_DENSITY[item.food_category];
  if (!density) return null;
  if (item.estimated_edible_weight_grams_min == null || item.estimated_edible_weight_grams_max == null) return null;

  const weightMin = item.estimated_edible_weight_grams_min;
  const weightMax = item.estimated_edible_weight_grams_max;
  return {
    protein_min: Math.round(weightMin * density.proteinPerGramMin),
    protein_max: Math.round(weightMax * density.proteinPerGramMax),
    calories_min: Math.round(weightMin * density.caloriesPerGramMin),
    calories_max: Math.round(weightMax * density.caloriesPerGramMax),
  };
}

/** One item's portion -> nutrition step:
 *  - Counted pieces (count x per-piece grams) replace the model's own
 *    weight, for protein categories and dishes alike.
 *  - A protein-category item that is the food itself gets its calories and
 *    protein from the density table, as before.
 *  - Anything else, including a dish that merely contains a protein (chicken
 *    momos, egg fried rice), keeps the model's calorie density but has it
 *    bounded for its kind of dish and applied to the counted weight. */
function recalculateItem(item: FoodItem): FoodItem {
  const counted = pieceWeightRange(item);
  const usesCategoryDensity = !!item.food_category && item.food_category !== "other" && !isCompositeDish(item);

  if (usesCategoryDensity) {
    const weighed =
      counted && item.food_category !== "egg"
        ? {
            ...item,
            estimated_edible_weight_grams_min: counted[0],
            estimated_edible_weight_grams_max: counted[1],
            estimated_cooked_weight_grams: formatGramRange(counted),
          }
        : item;
    const computed = computeItemNutrition(weighed);
    if (computed) return { ...weighed, ...computed };
  }
  return applyDishCalorieBounds(item, counted);
}

/** Replaces each categorized item's calories/protein with the code-computed
 * value from its portion estimate, bounds every other item's calories per
 * gram for its kind of dish, and re-sums the meal totals from the (possibly
 * now-corrected) items — so an inflated number the model attached to a
 * small visible portion never survives into the final estimate. Items with
 * neither a usable category/portion nor a dish class or piece count are
 * left exactly as the model reported them. */
export function recalculateNutritionFromPortions(analysis: FoodAnalysisResult): FoodAnalysisResult {
  const foods = analysis.foods.map(recalculateItem);

  const sum = (key: keyof Pick<FoodItem, "calories_min" | "calories_max" | "protein_min" | "protein_max" | "carbs_min" | "carbs_max" | "fat_min" | "fat_max" | "fiber_min" | "fiber_max">) =>
    Math.round(foods.reduce((total, f) => total + (f[key] ?? 0), 0));

  // Carbs, fat and fibre are only ever rescaled by the dish bounds. Re-sum
  // them only when that happened, so a meal no bound touched keeps the
  // model's own totals exactly as before.
  const macrosRescaled = foods.some(
    (f, i) =>
      f.carbs_min !== analysis.foods[i].carbs_min ||
      f.carbs_max !== analysis.foods[i].carbs_max ||
      f.fat_min !== analysis.foods[i].fat_min ||
      f.fat_max !== analysis.foods[i].fat_max ||
      f.fiber_min !== analysis.foods[i].fiber_min ||
      f.fiber_max !== analysis.foods[i].fiber_max
  );

  return {
    ...analysis,
    foods,
    total_calories_min: sum("calories_min"),
    total_calories_max: sum("calories_max"),
    total_protein_min: sum("protein_min"),
    total_protein_max: sum("protein_max"),
    ...(macrosRescaled
      ? {
          total_carbs_min: sum("carbs_min"),
          total_carbs_max: sum("carbs_max"),
          total_fat_min: sum("fat_min"),
          total_fat_max: sum("fat_max"),
          total_fiber_min: sum("fiber_min"),
          total_fiber_max: sum("fiber_max"),
        }
      : {}),
  };
}

const SMALL_PORTIONS: Array<FoodItem["portion_size"]> = ["tiny", "small"];
const MEAT_CATEGORIES: FoodCategory[] = ["chicken", "fish", "red_meat", "beef", "pork", "shellfish"];

/** Item- and meal-level "does the wording match the numbers?" check. A
 * small/tiny meat portion, a 1-2 egg omelette, or avocado shouldn't be
 * quietly carrying a large protein number even after the density-based
 * recalculation above (e.g. if the model's own edible-weight estimate was
 * itself too generous for the size bucket it chose) — and the meal total
 * shouldn't exceed ~45g protein without a clearly large item to justify it. */
export function applyPortionConsistencyCaps(analysis: FoodAnalysisResult): FoodAnalysisResult {
  const foods = analysis.foods.map((item) => {
    let proteinMax = item.protein_max;

    if (MEAT_CATEGORIES.includes(item.food_category as FoodCategory) && SMALL_PORTIONS.includes(item.portion_size) && proteinMax > 25) {
      proteinMax = 25;
    }
    if (item.food_category === "egg" && (item.egg_count_max ?? 2) <= 2 && proteinMax > 14) {
      proteinMax = 14;
    }
    if (item.food_category === "avocado" && proteinMax > 3) {
      proteinMax = 3;
    }
    if (item.food_category === "seeds_nuts" && proteinMax > 4) {
      proteinMax = 4;
    }

    if (proteinMax === item.protein_max) return item;
    return { ...item, protein_max: proteinMax, protein_min: Math.min(item.protein_min, proteinMax) };
  });

  let totalProteinMin = Math.round(foods.reduce((t, f) => t + f.protein_min, 0));
  let totalProteinMax = Math.round(foods.reduce((t, f) => t + f.protein_max, 0));
  let portionConfidence = analysis.portion_confidence;

  // Meal-level cap: >45g total protein needs a clearly large protein item
  // to back it up (150g+ meat/fish, a large paneer/tofu portion, or 3+
  // eggs) — otherwise the estimate is scaled down rather than trusted.
  const hasLargeProteinSupport = foods.some((f) => {
    if (MEAT_CATEGORIES.includes(f.food_category as FoodCategory) || f.food_category === "paneer" || f.food_category === "tofu") {
      return f.portion_size === "large" || f.portion_size === "very_large" || (f.estimated_edible_weight_grams_min ?? 0) >= 150;
    }
    if (f.food_category === "egg") return (f.egg_count_min ?? 0) >= 3;
    return false;
  });

  if (totalProteinMax > 45 && !hasLargeProteinSupport) {
    const scale = 45 / totalProteinMax;
    totalProteinMax = 45;
    totalProteinMin = Math.round(Math.min(totalProteinMin, 40) * (totalProteinMin > 40 ? scale : 1));
    // The estimate had to be scaled down from what was reported — that's a
    // genuine reason for the resulting number to be uncertain, expressed
    // through the same portion_confidence field the caveat logic reads,
    // rather than a separate one-off flag.
    portionConfidence = "low";
  }

  return { ...analysis, foods, total_protein_min: totalProteinMin, total_protein_max: totalProteinMax, portion_confidence: portionConfidence };
}

/** Defense-in-depth beyond the prompt's own "check yourself" instruction:
 * the model can still return an inflated protein estimate. Rather than
 * silently trusting a 50g+ protein number, this marks portion_confidence
 * "low" (unless the model was already highly confident) so the caller
 * asks the user to confirm the protein portion instead of jumping straight
 * to "Reply Yes to save". It never rewrites the numbers itself — only a
 * human correction or the model's own re-estimate should do that. */
/** A kitchen-scale reading that may include the bowl or plate halves or
 * doubles the meal, so it always pauses for one question rather than
 * relying on the prompt alone: in live testing, an unrelated one-line
 * prompt change was enough for the model to log a 406g reading as 406g of
 * dal, confidently, without asking. Never applied to a correction, which
 * is the person's answer: asking again there could loop. */
export function applyScaleReadingCheck(analysis: FoodAnalysisResult, isCorrection: boolean): FoodAnalysisResult {
  const reading = analysis.scale_reading_grams;
  if (isCorrection || typeof reading !== "number" || !(reading > 0) || analysis.scale_zeroed === "yes") return analysis;
  const question = `Was the scale zeroed with the bowl or plate on it, or does the ${Math.round(reading)} g include it?`;
  const existing = analysis.has_high_impact_ambiguity ? analysis.clarification_question : undefined;
  return {
    ...analysis,
    has_high_impact_ambiguity: true,
    portion_confidence: "low",
    high_impact_ambiguity_reason: analysis.high_impact_ambiguity_reason ?? "a scale reading may include the container's weight",
    clarification_question: existing && !/zero|tare/i.test(existing) ? `${existing} Also: ${question.charAt(0).toLowerCase()}${question.slice(1)}` : existing ?? question,
  };
}

function applyHighProteinSanityCheck(analysis: FoodAnalysisResult): FoodAnalysisResult {
  if (analysis.total_protein_max > 50 && analysis.confidence !== "high" && analysis.portion_confidence !== "low") {
    return { ...analysis, portion_confidence: "low" };
  }
  return analysis;
}

/** True when the estimated protein/calorie range is wide enough that the
 * actual amount eaten could be meaningfully different depending on where
 * in the range it falls — computed from the numbers themselves rather
 * than trusting the model's own subjective sense of its range, since that
 * was exactly the kind of self-assessed uncertainty that got over-applied. */
export function estimateRangeIsWide(analysis: FoodAnalysisResult): boolean {
  const proteinSpread = analysis.total_protein_max - analysis.total_protein_min;
  const calorieSpread = analysis.total_calories_max - analysis.total_calories_min;
  return proteinSpread >= 15 || calorieSpread >= 250;
}

/** Whether to show portion-uncertainty language at all — gated on
 * specific, structured signals (see the fields on FoodAnalysisResult)
 * rather than a single blanket flag the model could set too liberally. A
 * clear photo of a clearly small portion should NOT trip this just
 * because the portion happens to be small. */
export function needsPortionConfirmation(analysis: FoodAnalysisResult): boolean {
  return (
    analysis.portion_confidence === "low" ||
    analysis.image_quality === "poor" ||
    analysis.food_visibility === "partial" ||
    analysis.food_visibility === "hidden" ||
    analysis.has_hidden_protein_food === true ||
    estimateRangeIsWide(analysis) ||
    analysis.confidence === "low"
  );
}

// ---------------------------------------------------------------------------
// Confidence-based auto-save decision. Turns the model's raw confidence/
// ambiguity signals into a single action: auto-save (high or medium
// confidence) or pause for a targeted clarification (low confidence, or
// any high-impact food-identity ambiguity regardless of overall
// confidence — guessing wrong between tofu/paneer/chicken isn't a minor
// rounding error the way an imprecise gram weight is).
// ---------------------------------------------------------------------------

export type ConfidenceLevel = "high" | "medium" | "low";

export interface SaveDecision {
  confidenceLevel: ConfidenceLevel;
  hasHighImpactAmbiguity: boolean;
  highImpactAmbiguityReason?: string;
  clarificationQuestion?: string;
  shouldAutoSave: boolean;
  shouldAskClarification: boolean;
}

export function computeSaveDecision(analysis: FoodAnalysisResult): SaveDecision {
  if (analysis.has_high_impact_ambiguity) {
    return {
      confidenceLevel: "low",
      hasHighImpactAmbiguity: true,
      highImpactAmbiguityReason: analysis.high_impact_ambiguity_reason,
      clarificationQuestion: analysis.clarification_question,
      shouldAutoSave: false,
      shouldAskClarification: true,
    };
  }

  const identityUnclear = analysis.confidence === "low" || analysis.food_identity_confidence === "low";
  if (identityUnclear) {
    return {
      confidenceLevel: "low",
      hasHighImpactAmbiguity: false,
      clarificationQuestion: analysis.clarification_question,
      shouldAutoSave: false,
      shouldAskClarification: true,
    };
  }

  // No blocking ambiguity — always safe to auto-save. "medium" only means
  // the reply should flag some portion uncertainty (needsPortionConfirmation)
  // or the model wasn't fully confident about identity/portion — not that
  // saving should be withheld.
  const isHighConfidence =
    analysis.confidence === "high" &&
    analysis.food_identity_confidence !== "medium" &&
    !needsPortionConfirmation(analysis);

  return {
    confidenceLevel: isHighConfidence ? "high" : "medium",
    hasHighImpactAmbiguity: false,
    shouldAutoSave: true,
    shouldAskClarification: false,
  };
}

/** Answers a free-standing nutrition/hypothetical question (e.g. "if this
 * was pasta instead, what would be my calories?") without touching any
 * pending or saved meal. Kept intentionally lightweight — plain text
 * generation, not the structured JSON food-analysis prompt. */
export async function answerNutritionQuestion(question: string, mealContext?: string): Promise<string> {
  const model = genAI.getGenerativeModel({ model: "gemini-2.5-flash" });
  const prompt = `You are Tistra Health, a warm, concise nutrition assistant. Answer the user's question in 2-3 short sentences, using approximate ranges rather than false precision. Do not say you are saving, logging, or updating anything — you are only answering a question. Give general food-balance and wellness guidance only — never disease-specific advice (e.g. diabetes, kidney disease, hypertension, heart disease, pregnancy, eating disorders, cancer, liver disease, medication interactions, or lab result interpretation). If the question touches one of those, answer only in general food-balance terms; a separate notice already tells the user to involve a doctor or dietitian for anything condition-specific, so you do not need to add that yourself.${
    mealContext ? `\n\nThe meal currently being discussed: ${mealContext}` : ""
  }\n\nUser question: ${question}`;

  const result = await Promise.race([
    model.generateContent(prompt),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("Gemini request timed out")), 20_000)
    ),
  ]);
  return result.response.text().trim();
}

// ---------------------------------------------------------------------------
// Meal labeling
// ---------------------------------------------------------------------------

const DRINK_TYPES: MealType[] = ["tea", "coffee", "wine", "juice", "drink"];

export function isDrinkMealType(mealType: MealType): boolean {
  return DRINK_TYPES.includes(mealType);
}

/** Time-of-day default label for non-drink meals — a drink is always
 * labeled by what it is (Tea/Coffee/Wine/Juice), never squashed into
 * "Snack" just because of the clock. */
function defaultMealTypeByTime(date: Date, timezone?: string): MealType {
  const hour = Number(
    new Intl.DateTimeFormat("en-US", { hour: "numeric", hour12: false, timeZone: timezone || "Asia/Kolkata" }).format(date)
  );
  if (hour >= 5 && hour < 10.5) return "breakfast";
  if (hour >= 10.5 && hour < 15.5) return "lunch";
  if (hour >= 15.5 && hour < 18.5) return "snack";
  if (hour >= 18.5 && hour < 22.5) return "dinner";
  return "snack";
}

/** Resolves the final label to show/save for a meal from the MODEL'S OWN
 * guess: drinks keep their specific label (Tea, Coffee, Wine, Juice) since
 * that's a real visual signal the model can see. For everything else, the
 * clock — not the model — decides breakfast/lunch/dinner/snack.
 *
 * The vision prompt is never told the current time, so a model-guessed
 * "lunch" for a plate of rice and curry photographed at 9pm is just a
 * coin-flip on food appearance, not a real signal — a bug that showed up
 * as meals sent well into dinner hours getting saved as "lunch". Time of
 * day is a far more reliable signal for meal categorization than a vision
 * model's guess, so it's now authoritative for the four standard types.
 *
 * This must only be used for the model's own initial/re-estimated guess —
 * an EXPLICIT user correction ("change to lunch") must bypass this and be
 * saved exactly as asked; see detectMealTypeChange's call site in
 * conversation-handler.ts, which does not call this function. */
export function resolveMealLabel(
  mealType: MealType,
  now: Date = new Date(),
  timezone?: string,
  opts: { userStated?: boolean } = {}
): MealType {
  if (isDrinkMealType(mealType)) return mealType;
  // A meal type the PERSON stated beats the clock. The time-of-day default
  // exists because the model guessing "breakfast" from a photo of eggs at
  // 9pm is usually wrong — but it was applied unconditionally, so someone
  // replying "this is my snack" to a dinner logged at 8pm got told
  // "I've updated dinner". Their answer was discarded, not misunderstood.
  if (opts.userStated) return mealType;
  return defaultMealTypeByTime(now, timezone);
}

/** The meal type a person named in their own words, or null.
 *
 * Deliberately narrow: it matches someone LABELLING the meal ("this is a
 * snack", "make it breakfast"), not merely mentioning a word in passing
 * ("I had a snack earlier, this is dinner" must not match "snack"). A
 * false positive here relabels a meal the person did not ask to relabel,
 * which is worse than missing one. */
export function statedMealType(text: string | null | undefined): MealType | null {
  if (!text) return null;
  const t = text.toLowerCase().trim();
  // A reply that OPENS with the meal name — "Lunch, chicken rice", "dinner:
  // fish and rice", "Lunch!" — is an answer, not a mention. The word must
  // be followed by a separator or the end of the message, so "lunch was
  // late today" still does not match.
  const lead = t.match(/^(breakfast|lunch|dinner|supper|snacks?)(?:\s*[,:;!.\-–—]|\s*$)/);
  if (lead) {
    const word = lead[1];
    return word === "supper" ? "dinner" : word.startsWith("snack") ? "snack" : (word as MealType);
  }
  const names: Array<[MealType, RegExp]> = [
    ["breakfast", /breakfast/],
    ["lunch", /lunch/],
    ["dinner", /dinner|supper/],
    ["snack", /snacks?/],
  ];
  // "this is my snack", "it's a snack", "change to snack", "mark as snack",
  // "log as snack", "make it snack" — a statement about THIS meal.
  const LABELLING = [
    /\b(?:this|it|that)\s+(?:is|was|'s)\s+(?:my|a|an|the)?\s*$/,
    /\b(?:change|changed|switch|move|mark|log|save|make)\s+(?:it|this|that)?\s*(?:to|as|into)?\s*$/,
    /^(?:it'?s|this is|actually,?\s*(?:it'?s|this is))\s+(?:my|a|an|the)?\s*$/,
  ];
  for (const [type, pattern] of names) {
    const m = t.match(pattern);
    if (!m || m.index === undefined) continue;
    const before = t.slice(0, m.index);
    if (LABELLING.some((p) => p.test(before))) return type;
    // Bare answer to "what meal was this?" — the whole message is the word.
    if (t.replace(/[^a-z]/g, "") === type) return type;
  }
  return null;
}

export function formatMealLabel(mealType: MealType): string {
  if (mealType === "other") return "meal";
  return mealType.charAt(0).toUpperCase() + mealType.slice(1);
}

// ---------------------------------------------------------------------------
// Response tone: small phrase pools instead of one repeated line.
// Selection is deterministic-but-varied (based on a seed derived from the
// conversation), not truly random, so it doesn't feel like dice rolls.
// ---------------------------------------------------------------------------

const CORRECTION_ACKS = [
  "Got it — updated.",
  "You're right — I've revised the estimate.",
  "Thanks, I'll use your correction.",
  "Okay, revised estimate:",
];

const SAVE_ACKS = ["Saved.", "Done — saved.", "Logged."];

const UNCERTAINTY_LEADS = [
  "I'm not fully sure, but this looks like:",
  "This looks like it may be:",
  "I may need your help with this one — I think it's:",
];

// Reason-specific caveat lines, picked by pickPortionCaveatLine() based on
// WHICH signal actually tripped needsPortionConfirmation() — a generic
// "small portion, correct me if there was more" line no longer exists,
// since it conflated "small" (fine on its own) with "uncertain" (the
// actual reason a caveat is warranted).
const HIDDEN_FOOD_CAVEAT_LINES = [
  "Portion size is hard to judge because some of the food is partly hidden.",
  "Some of this looks partly covered, so the estimate may change if there was more underneath.",
  "The protein-heavy item looks partly hidden, so the estimate could be higher if there's more underneath.",
];
const IMAGE_QUALITY_CAVEAT_LINES = [
  "The photo makes this a little hard to judge clearly.",
  "I'm estimating only what's visible — the photo makes it hard to be precise.",
];
const WIDE_RANGE_CAVEAT_LINES = [
  "Portion size is hard to estimate precisely from this angle.",
  "I'm estimating only what's visible — the amount could be a bit more or less.",
];
const GENERIC_CAVEAT_LINES = [
  "I'm estimating only what's visible.",
  "I may need your help with the portion size.",
];

const DISCARD_ACKS = [
  "Got it — nothing saved.",
  "No problem — I won't record this.",
  "Okay, I've skipped this meal.",
];

// Distinct from DISCARD_ACKS: this is for removing a meal that was ALREADY
// auto-saved (Undo), not for discarding one that was never saved.
const UNDO_ACKS = [
  "Got it — I removed that log.",
  "Done — that log has been removed.",
  "Removed.",
];

function seededPick(phrases: string[], seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  return phrases[hash % phrases.length];
}

export function pickCorrectionAck(seed: string): string {
  return seededPick(CORRECTION_ACKS, seed);
}
export function pickSaveAck(seed: string): string {
  return seededPick(SAVE_ACKS, seed);
}
export function pickUncertaintyLead(seed: string): string {
  return seededPick(UNCERTAINTY_LEADS, seed);
}
/** Picks a caveat line specific to whichever signal actually justified
 * showing one — checked in the same rough order as needsPortionConfirmation
 * so the wording matches the real reason (hidden food, image quality, or a
 * genuinely wide range), rather than a one-size-fits-all sentence. */
export function pickPortionCaveatLine(analysis: FoodAnalysisResult, seed: string): string {
  if (analysis.has_hidden_protein_food || analysis.food_visibility === "partial" || analysis.food_visibility === "hidden") {
    return seededPick(HIDDEN_FOOD_CAVEAT_LINES, seed);
  }
  if (analysis.image_quality === "poor") {
    return seededPick(IMAGE_QUALITY_CAVEAT_LINES, seed);
  }
  if (estimateRangeIsWide(analysis)) {
    return seededPick(WIDE_RANGE_CAVEAT_LINES, seed);
  }
  return seededPick(GENERIC_CAVEAT_LINES, seed);
}
export function pickDiscardAck(seed: string): string {
  return seededPick(DISCARD_ACKS, seed);
}
export function pickUndoAck(seed: string): string {
  return seededPick(UNDO_ACKS, seed);
}

// ---------------------------------------------------------------------------
// Message builders
// ---------------------------------------------------------------------------

function foodLines(analysis: FoodAnalysisResult): string {
  return analysis.foods
    .map((f) => `- ${f.name} — ${f.visible_quantity || f.quantity}`)
    .join("\n");
}

// Exported so the WhatsApp conversation handler can add a just-saved meal's
// own macros onto a pre-fetch of the day's prior totals (see
// conversation-handler.ts's saveMeal call sites) — a Supabase read
// immediately after a write isn't guaranteed to observe that write (pooled
// connections/read replicas), so "Today so far" is computed by adding this
// meal's numbers in-memory rather than re-querying meal_logs after insert.
export function avgProtein(a: FoodAnalysisResult) {
  return Math.round((a.total_protein_min + a.total_protein_max) / 2);
}
export function avgCal(a: FoodAnalysisResult) {
  return Math.round((a.total_calories_min + a.total_calories_max) / 2);
}
export function avgCarbs(a: FoodAnalysisResult) {
  return Math.round((a.total_carbs_min + a.total_carbs_max) / 2);
}
export function avgFat(a: FoodAnalysisResult) {
  return Math.round((a.total_fat_min + a.total_fat_max) / 2);
}

/** The one estimate/confirmation message used for every case: first-time
 * identification, a correction, or a low-confidence guess. Replaces the old
 * per-audience "What a lovely meal!" builders. */
export function buildEstimateMessage(
  analysis: FoodAnalysisResult,
  opts: { isCorrection?: boolean; seed: string }
): string {
  const protein = avgProtein(analysis);
  const cal = avgCal(analysis);
  const carbs = avgCarbs(analysis);
  const fat = avgFat(analysis);
  const estimate = `Estimated: ${protein}g protein · ${carbs}g carbs · ${fat}g fat · ${cal} kcal.`;
  // Only shown when a specific, structured signal actually warrants it
  // (hidden food, poor image quality, a genuinely wide range, or low
  // model/portion confidence) — not by default, and not just because the
  // portion happens to be small. See needsPortionConfirmation().
  const portionFlag = needsPortionConfirmation(analysis);
  const portionCheck = portionFlag
    ? `\n\n${pickPortionCaveatLine(analysis, opts.seed)}${
        protein > 50 ? " Was the protein portion larger than what's visible here?" : ""
      }`
    : "";

  if (opts.isCorrection) {
    const ack = pickCorrectionAck(opts.seed);
    return `${ack}\n\n${foodLines(analysis)}\n\n${estimate}${portionCheck}\n\nReply *Yes* to save, tell me what else to change, or reply *Skip* to discard.`;
  }

  if (analysis.confidence === "low" || portionFlag) {
    const lead = pickUncertaintyLead(opts.seed);
    return `${lead}\n${foodLines(analysis)}\n\n${estimate}${portionCheck}\n\nReply *Yes* to save, type a correction, or reply *Skip* to discard.`;
  }

  return `I think this is:\n${foodLines(analysis)}\n\n${estimate}\n\nReply *Yes* to save, type a correction, or reply *Skip* to discard.`;
}

export function buildClarificationMessage(seed: string): string {
  return "I couldn't identify this clearly. Is this tea, coffee, soup, or something else?";
}

/** Used when a correction strongly conflicts with what the photo looked
 * like (e.g. photo looked like tea, user says "wine") — one clarifying
 * question before saving, per the "user correction wins, but obvious
 * mismatches get one check" rule. */
export function buildContradictionCheckMessage(originalGuess: string, correctedTo: string): string {
  return `Got it — you're correcting this to ${correctedTo}. The photo looks like ${originalGuess}, so just checking: should I log this as ${correctedTo}?\n\nReply *Yes* to save as ${correctedTo}, or tell me the correct item.`;
}

export function buildSavedMessage(
  analysis: FoodAnalysisResult,
  resolvedLabel: MealType,
  opts: {
    seed: string;
    timezone?: string;
    dailyTotals?: { protein: number; calories: number; carbs: number; fat: number; targetProteinG?: number } | null;
    /** See buildAutoSaveMessage. */
    foodQuality?: string | null;
  }
): string {
  const protein = avgProtein(analysis);
  const cal = avgCal(analysis);
  const carbs = avgCarbs(analysis);
  const fat = avgFat(analysis);
  const label = formatMealLabel(resolvedLabel);

  let msg = `✅ Saved as ${label}.\n${protein}g protein · ${carbs}g carbs · ${fat}g fat · ${cal} kcal.${opts.foodQuality ? `\n${opts.foodQuality}` : ""}`;

  if (opts.dailyTotals) {
    const { protein: totalProtein, calories: totalCalories, carbs: totalCarbs, fat: totalFat, targetProteinG } = opts.dailyTotals;
    const proteinPart = targetProteinG ? `${totalProtein}g / ${targetProteinG}g protein` : `${totalProtein}g protein`;
    msg += `\n\nToday so far: ${proteinPart} · ${totalCarbs}g carbs · ${totalFat}g fat · ${totalCalories.toLocaleString("en-IN")} kcal.`;
  }

  return msg;
}

/** The primary message for the new default flow: the meal was already
 * auto-saved (high or medium confidence, no blocking ambiguity) — this
 * reports what was logged rather than asking for a "Yes" that's no longer
 * required. Wording differs slightly by confidence level per the product
 * spec: "Logged X ✅ / I found:" for high confidence vs "Logged this
 * estimate as X ✅ / I'm estimating:" for medium, since medium confidence
 * is exactly the case where a portion caveat is more likely to apply too. */
export function buildAutoSaveMessage(
  analysis: FoodAnalysisResult,
  resolvedLabel: MealType,
  decision: SaveDecision,
  opts: {
    seed: string;
    dailyTotals?: { protein: number; calories: number; carbs: number; fat: number; targetProteinG?: number } | null;
    isClarificationResolution?: boolean;
    timezone?: string;
    /** Nutrition Guidance is on (see src/lib/guidance/whatsapp.ts): the
     * estimate becomes this meal's full nutrition, "Today so far" becomes
     * the day against the target, and the next-meal recommendation is
     * dropped. Guidance reports; it doesn't coach. */
    guidance?: { thisMeal: string; today: string };
    /** One line on discretionary calories, when there's something to say
     * (see src/lib/food-quality/whatsapp.ts). */
    foodQuality?: string | null;
  }
): string {
  const protein = avgProtein(analysis);
  const cal = avgCal(analysis);
  const carbs = avgCarbs(analysis);
  const fat = avgFat(analysis);
  const label = formatMealLabel(resolvedLabel).toLowerCase();
  const estimate = `Estimated: ${protein}g protein · ${carbs}g carbs · ${fat}g fat · ${cal} kcal.`;
  const portionCheck = needsPortionConfirmation(analysis) ? `\n\n${pickPortionCaveatLine(analysis, opts.seed)}` : "";
  const recommendation = opts.guidance
    ? null
    : buildMealRecommendation(analysis, resolvedLabel, opts.dailyTotals ?? null, opts.timezone);

  // A meal that just had its ambiguity resolved by the user reads slightly
  // differently ("Thanks — I've logged...") than a fresh, unprompted
  // auto-save ("Logged...").
  const lead = opts.isClarificationResolution
    ? (decision.confidenceLevel === "high"
        ? `Thanks — I've logged this as ${label} ✅\n\nI found:`
        : `Thanks — I've logged this estimate as ${label} ✅\n\nI'm estimating:`)
    : (decision.confidenceLevel === "high"
        ? `Logged ${label} ✅\n\nI found:`
        : `Logged this estimate as ${label} ✅\n\nI'm estimating:`);
  // Names the meal-type correction explicitly: people were replying
  // "Lunch" to a mislabelled meal and not being understood, and nothing
  // told them that was a thing they could do.
  const otherMeal = label === "lunch" ? "dinner" : "lunch";
  const closing = decision.confidenceLevel === "high"
    ? `Need to fix anything? Just reply with a correction — or the right meal, e.g. *${otherMeal}* — or say Undo to remove this log.`
    : `If anything is off, reply with a correction — or the right meal, e.g. *${otherMeal}* — or say Undo to remove this log.`;

  let msg = `${lead}\n${foodLines(analysis)}\n\n${opts.guidance ? opts.guidance.thisMeal : estimate}${opts.foodQuality ? `\n${opts.foodQuality}` : ""}${portionCheck}`;
  if (recommendation) msg += `\n\n${recommendation}`;
  if (opts.guidance) msg += `\n\n${opts.guidance.today}`;
  msg += `\n\n${closing}`;

  if (opts.dailyTotals && !opts.guidance) {
    const { protein: totalProtein, calories: totalCalories, carbs: totalCarbs, fat: totalFat, targetProteinG } = opts.dailyTotals;
    const proteinPart = targetProteinG ? `${totalProtein}g / ${targetProteinG}g protein` : `${totalProtein}g protein`;
    msg += `\n\nToday so far: ${proteinPart} · ${totalCarbs}g carbs · ${totalFat}g fat · ${totalCalories.toLocaleString("en-IN")} kcal.`;
  }

  return msg;
}

/** Forward-looking guidance for the meals remaining today — looks at this
 * meal alone first (protein/veg/carb presence, via the same rule-based
 * classifyMeal used for the admin review console), then folds in today's
 * cumulative protein vs. target so a protein-light meal right after a
 * protein-heavy one doesn't get flagged unnecessarily. Never shown for
 * dinner — there's no "next meal today" left to give advice for. Returns
 * null when there's nothing worth saying (well-rounded meal with no
 * target context to react to). */
export function buildMealRecommendation(
  analysis: FoodAnalysisResult,
  resolvedLabel: MealType,
  dailyTotals: { protein: number; targetProteinG?: number } | null,
  timezone?: string
): string | null {
  if (resolvedLabel === "dinner") return null;
  const proteins = regionContextForTimezone(timezone).proteinExamples;

  const classified = classifyMeal({
    id: "preview",
    loggedAt: new Date().toISOString(),
    mealType: resolvedLabel,
    foods: analysis.foods,
    aiSummary: analysis.summary,
  });
  // Matches classifyMeal's own "proteinOk"/"vegOk" threshold (!== "missing")
  // rather than requiring the stricter "present" — a single named protein
  // item ("chicken curry") only counts as "partial" under classifyMeal's
  // count-based rule, which would otherwise make this flag nearly every
  // ordinary single-dish meal as protein-light.
  const mealHasProtein = classified.proteinAnchorStatus !== "missing";
  const mealHasVeg = classified.vegetableFiberStatus !== "missing";
  const wellRounded = mealHasProtein && mealHasVeg;

  const targetProteinG = dailyTotals?.targetProteinG;
  if (!targetProteinG) {
    if (wellRounded) return "This meal was well-rounded — protein, veg, and carbs all covered.";
    if (!mealHasProtein) return `This meal was light on protein — try to include a protein source (${proteins}) in your next meal.`;
    if (!mealHasVeg) return "Good protein here — add a vegetable, salad, or fruit to your next meal to round out the day.";
    return null;
  }

  const totalProtein = dailyTotals!.protein;
  const onTrack = targetProteinG - totalProtein <= 10;

  if (wellRounded) {
    return onTrack
      ? `This meal was well-rounded — protein, veg, and carbs all covered, and you're right on track for your ${targetProteinG}g protein target today.`
      : `This meal was well-rounded — protein, veg, and carbs all covered. You're at ${totalProtein}g of your ${targetProteinG}g protein target today, so keep a protein source in mind for your next meal to close the gap.`;
  }

  if (!mealHasProtein) {
    return onTrack
      ? `This meal was light on protein, but you've already hit ${totalProtein}g of your ${targetProteinG}g target today from earlier meals — no need to add more, feel free to focus on vegetables for your next meal instead.`
      : `This meal was light on protein, and you're only at ${totalProtein}g of your ${targetProteinG}g target today — try to include a protein source (${proteins}) in your next meal.`;
  }

  if (!mealHasVeg) {
    return "Good protein here — add a vegetable, salad, or fruit to your next meal to round out the day.";
  }

  return null;
}

/** Used when computeSaveDecision found a specific, high-impact food-
 * identity ambiguity (tofu vs paneer vs chicken, 1 egg vs 3, etc.) — asks
 * exactly that question and nothing else, without showing a confident
 * nutrition estimate that would misrepresent an unresolved guess. */
export function buildHighImpactClarificationMessage(analysis: FoodAnalysisResult, decision: SaveDecision): string {
  const question = decision.clarificationQuestion || "Could you tell me what this item is?";
  const lowered = question.charAt(0).toLowerCase() + question.slice(1);
  const otherFoods = analysis.foods.filter((f) => !f.is_ambiguous).map((f) => f.name);
  const otherLine = otherFoods.length > 0 ? `\n\nI also see ${otherFoods.join(", ")}.` : "";
  return `I can estimate this, but one item changes the nutrition a lot: ${lowered}${otherLine}\n\nReply with the item name and I'll log it.`;
}

/** Used when overall/food-identity confidence is low without a specific
 * named ambiguity (e.g. a blurry or very unclear photo) — asks for more
 * detail rather than guessing, but stays generic since there's no single
 * targeted question to ask. */
export function buildLowConfidenceClarificationMessage(decision: SaveDecision, timezone?: string): string {
  if (decision.clarificationQuestion) {
    return `${decision.clarificationQuestion}\n\nReply with more detail and I'll log it, or say Skip if you don't want to record this.`;
  }
  const example = regionContextForTimezone(timezone).mealExample;
  return `I'm not fully sure what this is — could you describe it? (e.g. "${example}") Or say Skip if you don't want to record this.`;
}

/** Used when a correction arrives for an already-auto-saved meal — updates
 * happen silently in place (no "Reply Yes" needed, since the user already
 * gave a definitive correction), so this just reports the new numbers. */
export function buildCorrectionUpdateMessage(
  resolvedLabel: MealType,
  analysis: FoodAnalysisResult,
  /** Nutrition Guidance is on: report the corrected meal in full and where
   * the day now stands, as buildAutoSaveMessage does. */
  guidance?: { thisMeal: string; today: string },
  /** See buildAutoSaveMessage. */
  foodQuality?: string | null
): string {
  const note = foodQuality ? `\n${foodQuality}` : "";
  const lead = `Thanks for the correction — I've updated ${formatMealLabel(resolvedLabel).toLowerCase()}.`;
  if (guidance) return `${lead}\n\n${guidance.thisMeal}${note}\n\n${guidance.today}`;
  const protein = avgProtein(analysis);
  const cal = avgCal(analysis);
  return `${lead}\n\nNew estimate: ${protein}g protein · ${cal} kcal.${note}`;
}
