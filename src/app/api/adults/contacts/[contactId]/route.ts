import { NextRequest, NextResponse } from "next/server";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import {
  updateContact,
  getContactDetails,
  getOrCreateFamilyInvite,
  regenerateFamilyInvite,
  revokeFamilyInvite,
  markFamilyInviteLinkOpened,
} from "@/app/(adults)/adults/dashboard/actions";
import { CONTACT_AVATARS_BUCKET, resolveSignedContactAvatarUrl } from "@nutriai/nutrition-core";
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


// Plain HTTP route instead of a Server Action — Server Actions on this
// deployment (Cloudflare Pages via @cloudflare/next-on-pages) intermittently
// fail with "Server Action ... was not found on the server" because
// different edge instances serving the same deployment can disagree on the
// action's encryption key/manifest. A regular fetch-based route sidesteps
// that mechanism entirely.
//
// Used to also update a separate adults_contact_goals row via a nested
// `body.goal` (upsertContactGoal) — that table's replaced entirely by the
// Food Balance Score's primary_nutrition_goal + profile fields, which are
// now just plain columns on the contact itself, so updateContact alone
// covers it.
//
// The family-invite endpoints (previously /api/adults/invites/family/[contactId])
// are folded into this file via a `?resource=invite` query param — the same
// Cloudflare Worker bundle-size reasoning as the GET handler below. This app
// was still over Cloudflare's 25MB limit even after the first round of
// route consolidation, so invite management moved in here too.
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ contactId: string }> }) {
  const { contactId } = await params;

  if (new URL(request.url).searchParams.get("resource") === "invite") {
    const result = await regenerateFamilyInvite(contactId);
    if ("error" in result) return NextResponse.json(result, { status: 400 });
    return NextResponse.json(result);
  }

  // "Don't show this one again" for a share card — folded in here rather
  // than a new route, same bundle-size reasoning as everywhere else in
  // this file. See src/lib/share-cards/selector.ts's doc comment on
  // dismissedConceptIds being caller-owned state.
  if (new URL(request.url).searchParams.get("resource") === "share-card-dismiss") {
    const body = await request.json().catch(() => null);
    const conceptId: string | undefined = body?.conceptId;
    if (!conceptId) return NextResponse.json({ error: "conceptId is required" }, { status: 400 });

    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

    const { data: row } = await supabase
      .from("adults_contacts")
      .select("dismissed_share_card_ids")
      .eq("id", contactId)
      .eq("caregiver_id", user.id)
      .maybeSingle();
    if (!row) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const next = Array.from(new Set([...(row.dismissed_share_card_ids ?? []), conceptId]));
    const { error } = await supabase
      .from("adults_contacts")
      .update({ dismissed_share_card_ids: next })
      .eq("id", contactId)
      .eq("caregiver_id", user.id);
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ ok: true });
  }

  // Macro target edit/reset — folded in here rather than a new route, same
  // bundle-size reasoning as everywhere else in this file. `body.targets`
  // present (even partially, e.g. only `{ protein: {...} }`) means "save
  // these as user_custom overrides"; `body.reset === true` clears
  // custom_macro_targets entirely so activeMacroTargets falls back to
  // Tistra's live recommendation for every macro.
  if (new URL(request.url).searchParams.get("resource") === "macro-targets") {
    const body = await request.json().catch(() => null);
    if (!body) return NextResponse.json({ error: "Invalid request body" }, { status: 400 });

    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

    const nextCustomMacroTargets = body.reset === true ? null : (body.targets ?? null);
    const { error } = await supabase
      .from("adults_contacts")
      .update({ custom_macro_targets: nextCustomMacroTargets, macro_targets_customized_at: new Date().toISOString() })
      .eq("id", contactId)
      .eq("caregiver_id", user.id);
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ ok: true });
  }

  // Contact avatar upload — multipart/form-data (a real image file), not
  // JSON like every other branch here, so this has to be checked before
  // the generic request.json() parse below. Folded into this same route
  // rather than a new file, same bundle-size reasoning as the rest of it.
  if (new URL(request.url).searchParams.get("resource") === "avatar") {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

    const { data: owned } = await supabase
      .from("adults_contacts")
      .select("id")
      .eq("id", contactId)
      .eq("caregiver_id", user.id)
      .maybeSingle();
    if (!owned) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const formData = await request.formData().catch(() => null);
    const file = formData?.get("photo");
    if (!(file instanceof File)) return NextResponse.json({ error: "No photo provided" }, { status: 400 });
    if (!file.type.startsWith("image/")) return NextResponse.json({ error: "File must be an image" }, { status: 400 });
    // Generous but bounded — a phone camera photo is typically 2-8MB;
    // this just guards against something wildly oversized.
    if (file.size > 8 * 1024 * 1024) return NextResponse.json({ error: "Image is too large (max 8MB)" }, { status: 400 });

    const extension = file.type.split("/")[1]?.replace("jpeg", "jpg") || "jpg";
    const path = `${contactId}/${Date.now()}.${extension}`;

    const admin = createServiceClient();
    const { error: uploadError } = await admin.storage
      .from(CONTACT_AVATARS_BUCKET)
      .upload(path, file, { contentType: file.type, upsert: false });
    if (uploadError) return NextResponse.json({ error: uploadError.message }, { status: 400 });

    const { error: updateError } = await admin
      .from("adults_contacts")
      .update({ photo_url: path })
      .eq("id", contactId);
    if (updateError) return NextResponse.json({ error: updateError.message }, { status: 400 });

    const photoUrl = await resolveSignedContactAvatarUrl(admin, path);
    return NextResponse.json({ photoUrl });
  }

  const body = await request.json().catch(() => null);
  if (!body) return NextResponse.json({ error: "Invalid request body" }, { status: 400 });

  try {
    const contactRes = await updateContact(contactId, body);
    if (contactRes.error) return NextResponse.json(contactRes, { status: 400 });

    return NextResponse.json({});
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Something went wrong. Please try again." },
      { status: 401 }
    );
  }
}

export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ contactId: string }> }) {
  const { contactId } = await params;
  const result = await revokeFamilyInvite(contactId);
  if ("error" in result) return NextResponse.json(result, { status: 400 });
  return NextResponse.json(result);
}

export async function POST(_request: NextRequest, { params }: { params: Promise<{ contactId: string }> }) {
  const { contactId } = await params;
  const result = await markFamilyInviteLinkOpened(contactId);
  if ("error" in result) return NextResponse.json(result, { status: 400 });
  return NextResponse.json(result);
}

// GET returns this contact's Food Balance Score — folded into this
// existing route file rather than a separate /api/v1/food-balance-score
// endpoint. Each additional route file costs ~550-650KB of near-fixed
// framework overhead in the compiled Cloudflare Worker (same lesson as the
// PATCH handler's own comment above), and that standalone route was
// exactly what pushed this app's Worker bundle over Cloudflare's 25 MiB
// limit and failed a deploy — see git history for the fix.
//
// With `?resource=invite`, returns/creates the family invite instead
// (folded in from the deleted /api/adults/invites/family/[contactId] route).
export async function GET(request: NextRequest, { params }: { params: Promise<{ contactId: string }> }) {
  const { contactId } = await params;
  if (new URL(request.url).searchParams.get("resource") === "invite") {
    const result = await getOrCreateFamilyInvite(contactId);
    if ("error" in result) return NextResponse.json(result, { status: 400 });
    return NextResponse.json(result);
  }

  if (!FOOD_BALANCE_SCORE_ENABLED) {
    return NextResponse.json({ error: "Not available" }, { status: 404 });
  }

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  const details = await getContactDetails(contactId);
  if (!details) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const { data: profileRow } = await supabase
    .from("adults_contacts")
    .select(
      "date_of_birth, age, weight_kg, height_cm, gender, activity_level, resistance_training_status, daily_movement_level, weekly_moderate_activity, strength_exercise_frequency, derived_activity_level, preferred_units, nutrition_goals, target_weight_kg, dietary_profile, dismissed_share_card_ids, custom_macro_targets"
    )
    .eq("id", contactId)
    .eq("caregiver_id", user.id)
    .single();

  const { data: previousSnapshot } = await supabase
    .from("food_balance_score_snapshots")
    .select("displayed_score")
    .eq("contact_id", contactId)
    .eq("contact_type", "adults_contact")
    .order("calculated_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  // For the "improvement" share-card concepts (More Balanced/Protein/
  // Fiber Than Last Week, Ultra-Processed Frequency Down) — the closest
  // snapshot at least 5 days old approximates "last week's" component
  // scores well enough without a dedicated weekly-digest job.
  const fiveDaysAgo = new Date();
  fiveDaysAgo.setDate(fiveDaysAgo.getDate() - 5);
  const { data: priorWeekSnapshot } = await supabase
    .from("food_balance_score_snapshots")
    .select("component_scores_json")
    .eq("contact_id", contactId)
    .eq("contact_type", "adults_contact")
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

  // Macro targets (calories/protein/carbs/fat/fiber) — a profile always
  // gets a macro-targets recommendation (defaulting to ["improve_nutrition"]
  // when no goal is selected yet), unlike the Food Balance Score's Goal
  // Alignment component, which is simply omitted without a goal.
  const macroProfile = profile ?? { ...mapRowToFoodBalanceProfile({ ...profileRow, nutrition_goals: ["improve_nutrition"] })! };
  const { recommendedMacroTargets, activeMacroTargets } = resolveMacroTargets(macroProfile, profileRow?.custom_macro_targets ?? undefined);

  // Recent-days actual-vs-target averages, fed into the recommendation
  // copy below (e.g. "You're averaging 82g protein against a target of
  // 125g") — a plain per-logged-day average over the same recent meal
  // history already fetched, not a new query.
  const distinctDays = new Set(details.meals.map((m) => m.loggedAt.slice(0, 10))).size || 1;
  const avgOf = (min: keyof (typeof details.meals)[number], max: keyof (typeof details.meals)[number]) =>
    details.meals.reduce((s, m) => s + ((m[min] as number) + (m[max] as number)) / 2, 0) / distinctDays;

  // Turns generic recommendation copy ("Add one protein source") into
  // Food-Profile-personalized examples ("Try Greek yogurt with fruit, or
  // paneer, tofu, eggs...") — see src/lib/food-balance/personalize.ts.
  const dietaryProfile = { ...DEFAULT_DIETARY_PROFILE, ...(profileRow?.dietary_profile ?? {}) };
  result.recommendations = personalizeFoodBalanceRecommendations(result.recommendations, dietaryProfile, {
    goal: profileRow?.nutrition_goals?.[0] ?? undefined,
    macroTargets: {
      protein: { averageG: avgOf("totalProteinMin", "totalProteinMax"), targetG: activeMacroTargets.protein.target },
      fiber: { averageG: avgOf("totalFiberMin", "totalFiberMax"), targetG: activeMacroTargets.fiber.target },
      carbs: { averageG: avgOf("totalCarbsMin", "totalCarbsMax"), targetG: activeMacroTargets.carbs.target },
    },
  });

  // Meal-specific recommendation engine (behind
  // meal_specific_nutrition_recommendations) — replaces the generic
  // "Include protein at breakfast" template-only copy with an actual
  // meal-level claim ("dinner has been low in protein") backed by this
  // person's real logs, sharing one daily pick with Today's Focus so the
  // two surfaces never contradict each other. Falls back to the existing
  // generic recommendations entirely when the flag is off or the engine
  // finds no meal with strong enough evidence.
  // Not while sharing is paused: the day's shared pick may already have been
  // made for the person themselves, from meals this viewer can't see.
  if (!details.contact.sharingPausedAt && isMealSpecificRecommendationsEnabledFor(contactId, user.email)) {
    const goal = profileRow?.nutrition_goals?.[0] as NutritionGoal | undefined;
    const todayLocalDate = new Date().toLocaleDateString("en-CA", { timeZone: details.contact.timezone });
    const mealSpecific = await getOrComputeDailyMealRecommendation({
      db: supabase,
      contactId,
      contactType: "adults_contact",
      workspaceId: details.contact.workspaceId,
      context: "food_balance",
      meals,
      timezone: details.contact.timezone,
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
        // Keep the existing generic list right behind it — it's still
        // useful context, just no longer the single top recommendation.
        ...result.recommendations.filter((r) => !RECOMMENDATION_CATEGORIES_MADE_REDUNDANT[mealSpecific.candidate.nutrient].includes(r.category)),
      ];
    }
  }

  if (result.calculatedAt) {
    await supabase.from("food_balance_score_snapshots").insert({
      contact_id: contactId,
      contact_type: "adults_contact",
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

  // Share cards ("Your wins") — folded into this same response rather
  // than a new route/endpoint, same bundle-size reasoning as the rest of
  // this file. Reuses the meals/component-scores already computed above.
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
    // Reuses the already-classified `meals` (mapMealLogToFoodBalanceInput
    // output, same order/index as details.meals) for the home-cooked/
    // vegetable signals used to pick relevant background photos (see
    // selectSharePhotos) — imageUrl itself only exists on the raw row.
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
