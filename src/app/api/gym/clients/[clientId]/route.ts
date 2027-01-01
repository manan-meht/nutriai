import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { updateClient, getClientDetails } from "@/app/(gym)/gym/dashboard/actions";
import { FOOD_BALANCE_SCORE_ENABLED, isMealSpecificRecommendationsEnabledFor } from "@/lib/billing/feature-flags";
import { mapMealLogToFoodBalanceInput, mapRowToFoodBalanceProfile, resolveMacroTargets } from "@/lib/food-balance/adapter";
import { discretionarySharesForScore } from "@/lib/food-balance/food-quality";
import { personalizeFoodBalanceRecommendations } from "@/lib/food-balance/personalize";
import { getOrComputeDailyMealRecommendation } from "@/lib/food-balance/daily-meal-recommendation";
import { NUTRIENT_TO_RECOMMENDATION_CATEGORY, RECOMMENDATION_CATEGORIES_MADE_REDUNDANT } from "@/lib/food-balance/meal-nutrient-recommendations";
import { DEFAULT_DIETARY_PROFILE } from "@/lib/dietary-profile";
import { calculateFoodBalanceScore, type NutritionGoal } from "@nutriai/health-scoring";
import { getEarnedCards, type ShareCardComponentScores } from "@/lib/share-cards/triggers";
import { SHARE_CARD_CONCEPTS } from "@/lib/share-cards/concepts";

// gym_clients has no timezone column (coaches/clients are assumed same
// region for this v1 — see packages/nutrition-core/src/gym.ts's own
// DEFAULT_TIMEZONE), so the meal-specific engine's local-date bucketing
// uses this same fallback rather than guessing per-client.
const GYM_DEFAULT_TIMEZONE = "Asia/Kolkata";


// Plain HTTP route instead of a Server Action — same reasoning as
// src/app/api/adults/contacts/[contactId]/route.ts (Server Actions on this
// Cloudflare Pages deployment intermittently fail with "Server Action ...
// was not found on the server"). First edit path for a gym client — it
// previously only supported add.
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ clientId: string }> }) {
  const { clientId } = await params;

  // "Don't show this one again" for a share card — see the identical
  // handler in src/app/api/adults/contacts/[contactId]/route.ts.
  if (new URL(request.url).searchParams.get("resource") === "share-card-dismiss") {
    const body = await request.json().catch(() => null);
    const conceptId: string | undefined = body?.conceptId;
    if (!conceptId) return NextResponse.json({ error: "conceptId is required" }, { status: 400 });

    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

    const { data: row } = await supabase
      .from("gym_clients")
      .select("dismissed_share_card_ids")
      .eq("id", clientId)
      .eq("trainer_id", user.id)
      .maybeSingle();
    if (!row) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const next = Array.from(new Set([...(row.dismissed_share_card_ids ?? []), conceptId]));
    const { error } = await supabase
      .from("gym_clients")
      .update({ dismissed_share_card_ids: next })
      .eq("id", clientId)
      .eq("trainer_id", user.id);
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ ok: true });
  }

  // Macro target edit/reset — see the identical handler in
  // src/app/api/adults/contacts/[contactId]/route.ts for the full rationale.
  if (new URL(request.url).searchParams.get("resource") === "macro-targets") {
    const body = await request.json().catch(() => null);
    if (!body) return NextResponse.json({ error: "Invalid request body" }, { status: 400 });

    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

    const nextCustomMacroTargets = body.reset === true ? null : (body.targets ?? null);
    const { error } = await supabase
      .from("gym_clients")
      .update({ custom_macro_targets: nextCustomMacroTargets, macro_targets_customized_at: new Date().toISOString() })
      .eq("id", clientId)
      .eq("trainer_id", user.id);
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ ok: true });
  }

  const body = await request.json().catch(() => null);
  if (!body) return NextResponse.json({ error: "Invalid request body" }, { status: 400 });

  try {
    const result = await updateClient(clientId, body);
    if (result.error) return NextResponse.json(result, { status: 400 });

    return NextResponse.json({});
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Something went wrong. Please try again." },
      { status: 401 }
    );
  }
}

// GET returns this client's Food Balance Score — folded into this route
// file rather than a separate /api/v1/food-balance-score endpoint. Each
// additional route file costs ~550-650KB of near-fixed framework overhead
// in the compiled Cloudflare Worker, and that standalone route was exactly
// what pushed this app's Worker bundle over Cloudflare's 25 MiB limit and
// failed a deploy — see git history for the fix.
export async function GET(request: NextRequest, { params }: { params: Promise<{ clientId: string }> }) {
  if (!FOOD_BALANCE_SCORE_ENABLED) {
    return NextResponse.json({ error: "Not available" }, { status: 404 });
  }

  const { clientId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  const details = await getClientDetails(clientId);
  if (!details) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const { data: profileRow } = await supabase
    .from("gym_clients")
    .select(
      "date_of_birth, age, weight_kg, height_cm, gender, activity_level, resistance_training_status, daily_movement_level, weekly_moderate_activity, strength_exercise_frequency, derived_activity_level, preferred_units, nutrition_goals, target_weight_kg, dietary_profile, dismissed_share_card_ids, custom_macro_targets"
    )
    .eq("id", clientId)
    .eq("trainer_id", user.id)
    .single();

  const { data: previousSnapshot } = await supabase
    .from("food_balance_score_snapshots")
    .select("displayed_score")
    .eq("contact_id", clientId)
    .eq("contact_type", "gym_client")
    .order("calculated_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  // See src/app/api/adults/contacts/[contactId]/route.ts's identical
  // comment — approximates "last week's" component scores for the
  // improvement share-card concepts without a dedicated weekly-digest job.
  const fiveDaysAgo = new Date();
  fiveDaysAgo.setDate(fiveDaysAgo.getDate() - 5);
  const { data: priorWeekSnapshot } = await supabase
    .from("food_balance_score_snapshots")
    .select("component_scores_json")
    .eq("contact_id", clientId)
    .eq("contact_type", "gym_client")
    .lte("calculated_at", fiveDaysAgo.toISOString())
    .order("calculated_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  const shares = await discretionarySharesForScore(details.meals.map((m) => m.id));
  const meals = details.meals.map((m) => mapMealLogToFoodBalanceInput(m, { discretionaryShare: shares.get(m.id) }));
  const profile = profileRow ? mapRowToFoodBalanceProfile(profileRow) : undefined;

  const result = calculateFoodBalanceScore({
    allMeals: meals,
    profile,
    previousDisplayedScore: previousSnapshot?.displayed_score ?? null,
  });

  const macroProfile = profile ?? { ...mapRowToFoodBalanceProfile({ ...profileRow, nutrition_goals: ["improve_nutrition"] })! };
  const { recommendedMacroTargets, activeMacroTargets } = resolveMacroTargets(macroProfile, profileRow?.custom_macro_targets ?? undefined);

  const distinctDays = new Set(details.meals.map((m) => m.loggedAt.slice(0, 10))).size || 1;
  const avgOf = (min: keyof (typeof details.meals)[number], max: keyof (typeof details.meals)[number]) =>
    details.meals.reduce((s, m) => s + ((m[min] as number) + (m[max] as number)) / 2, 0) / distinctDays;

  const dietaryProfile = { ...DEFAULT_DIETARY_PROFILE, ...(profileRow?.dietary_profile ?? {}) };
  result.recommendations = personalizeFoodBalanceRecommendations(result.recommendations, dietaryProfile, {
    goal: profileRow?.nutrition_goals?.[0] ?? undefined,
    macroTargets: {
      protein: { averageG: avgOf("totalProteinMin", "totalProteinMax"), targetG: activeMacroTargets.protein.target },
      fiber: { averageG: avgOf("totalFiberMin", "totalFiberMax"), targetG: activeMacroTargets.fiber.target },
      carbs: { averageG: avgOf("totalCarbsMin", "totalCarbsMax"), targetG: activeMacroTargets.carbs.target },
    },
  });

  // See src/app/api/adults/contacts/[contactId]/route.ts's identical
  // comment — meal-specific engine, shares one daily pick with Today's
  // Focus, falls back to the generic recommendations above when the flag
  // is off or there's no strong enough meal-level evidence.
  // Not while sharing is paused: the day's shared pick may already have been
  // made for the person themselves, from meals this viewer can't see.
  if (!details.client.sharingPausedAt && isMealSpecificRecommendationsEnabledFor(clientId, user.email)) {
    const goal = profileRow?.nutrition_goals?.[0] as NutritionGoal | undefined;
    const todayLocalDate = new Date().toLocaleDateString("en-CA", { timeZone: GYM_DEFAULT_TIMEZONE });
    const mealSpecific = await getOrComputeDailyMealRecommendation({
      db: supabase,
      contactId: clientId,
      contactType: "gym_client",
      workspaceId: details.client.workspaceId,
      context: "food_balance",
      meals,
      timezone: GYM_DEFAULT_TIMEZONE,
      todayLocalDate,
      dietaryProfile,
      dailyTargets: {
        protein: activeMacroTargets.protein.target,
        fiber: activeMacroTargets.fiber.target,
        calories: activeMacroTargets.calories.target,
      },
      goal,
    });
    if (mealSpecific) {
      const confidenceScore = mealSpecific.confidence === "high" ? 1 : mealSpecific.confidence === "moderate" ? 0.6 : 0.3;
      result.recommendations = [
        {
          id: `meal_specific_${mealSpecific.candidate.nutrient}_${mealSpecific.candidate.mealType ?? "general"}`,
          category: NUTRIENT_TO_RECOMMENDATION_CATEGORY[mealSpecific.candidate.nutrient] as (typeof result.recommendations)[number]["category"],
          title: mealSpecific.foodBalanceText.title,
          description: mealSpecific.foodBalanceText.description,
          reason: `Meal-specific recommendation (${mealSpecific.candidate.evidenceType})`,
          priority: 0,
          confidence: confidenceScore,
          exampleFoodIds: mealSpecific.foodBalanceText.exampleFoodIds,
        },
        ...result.recommendations.filter((r) => !RECOMMENDATION_CATEGORIES_MADE_REDUNDANT[mealSpecific.candidate.nutrient].includes(r.category)),
      ];
    }
  }

  if (result.calculatedAt) {
    await supabase.from("food_balance_score_snapshots").insert({
      contact_id: clientId,
      contact_type: "gym_client",
      raw_score: result.rawScore,
      displayed_score: result.score,
      food_foundation_score: result.foodFoundationScore,
      goal_alignment_score: result.goalAlignmentScore,
      component_scores_json: result.componentScores ?? {},
      confidence: result.confidence,
      status: result.status,
      recommendation_ids_json: result.recommendations.map((r) => r.id),
      scoring_version: result.scoringVersion,
      scoring_window_end: result.calculatedAt,
      calculated_at: result.calculatedAt,
    });
  }

  // Share cards ("Your wins") — see the identical block in
  // src/app/api/adults/contacts/[contactId]/route.ts for the full
  // rationale (folded in rather than a new route).
  const componentScores: ShareCardComponentScores = {
    macroAndFibreBalance: result.componentScores?.foodFoundation.macroAndFibreBalance.score ?? null,
    fruitAndVegetableIntake: result.componentScores?.foodFoundation.fruitAndVegetableIntake.score ?? null,
    homePreparedMealShare: result.componentScores?.foodFoundation.homePreparedMealShare.score ?? null,
    minimallyProcessedFoodBalance: result.componentScores?.foodFoundation.minimallyProcessedFoodBalance.score ?? null,
    proteinAdequacy: result.componentScores?.goalAlignment.proteinAdequacy?.score ?? null,
    fibreAdequacy: result.componentScores?.goalAlignment.fibreAdequacy?.score ?? null,
    goalAlignmentScore: result.goalAlignmentScore,
  };
  const priorComponentScores = priorWeekSnapshot?.component_scores_json as
    | { foodFoundation?: Record<string, { score: number | null }>; goalAlignment?: Record<string, { score: number | null }> }
    | undefined;
  const previousWeekComponentScores: ShareCardComponentScores | undefined = priorComponentScores
    ? {
        macroAndFibreBalance: priorComponentScores.foodFoundation?.macroAndFibreBalance?.score ?? null,
        fruitAndVegetableIntake: priorComponentScores.foodFoundation?.fruitAndVegetableIntake?.score ?? null,
        homePreparedMealShare: priorComponentScores.foodFoundation?.homePreparedMealShare?.score ?? null,
        minimallyProcessedFoodBalance: priorComponentScores.foodFoundation?.minimallyProcessedFoodBalance?.score ?? null,
      }
    : undefined;

  const dismissedIds = new Set(profileRow?.dismissed_share_card_ids ?? []);
  const earnedShareCards = getEarnedCards(SHARE_CARD_CONCEPTS, {
    // See the identical comment in the adults contact route — reuses the
    // already-classified `meals` for home-cooked/vegetable signals.
    meals: details.meals.map((m, i) => ({
      id: m.id,
      loggedAt: m.loggedAt,
      mealType: m.mealType,
      totalProteinMin: m.totalProteinMin,
      totalProteinMax: m.totalProteinMax,
      totalFiberMin: m.totalFiberMin,
      totalFiberMax: m.totalFiberMax,
      imageUrl: m.imageUrl,
      homeCookedLikelihood: meals[i].preparationSource === "home_prepared" ? "high" as const : meals[i].preparationSource === "restaurant_prepared" ? "low" as const : "unknown" as const,
      hasVegetableOrFruit: meals[i].foodGroups?.includes("vegetables") || (meals[i].vegetableServings ?? 0) > 0,
    })),
    componentScores,
    previousWeekComponentScores,
    distinctLoggingDaysThisWeek: result.dataCoverage.distinctLoggingDays,
    totalMealsAllTime: details.meals.length,
  }).filter((c) => !dismissedIds.has(c.concept.id));

  return NextResponse.json({ ...result, earnedShareCards, recommendedMacroTargets, activeMacroTargets });
}
