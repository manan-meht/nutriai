import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchHumanCorrectionsByMealLogId } from "./human-corrections";
import { fetchSharingPauses, isHiddenByPause, withoutPausedMeals } from "./sharing";
import { resolveSignedMealPhotoUrls } from "./storage";
import { computeMacroWindowSummaries, computeRollingWeekMealCount } from "./macro-summary";
import type { BiomarkerLog, ClientDetails, GymClient, MealLog, WorkoutLog } from "./types";

// gym_clients has no timezone column (unlike adults_contacts) — this fixed
// default is what every macroSummary computation for gym clients uses.
// Matches the default already used elsewhere for adults contacts that are
// missing a timezone.
const DEFAULT_TIMEZONE = "Asia/Kolkata";

interface ClientMealSummary {
  count: number;
  lastAt?: string;
  mealRows: Array<{
    logged_at: string;
    total_calories_min: number | null;
    total_calories_max: number | null;
    total_protein_min: number | null;
    total_protein_max: number | null;
    total_carbs_min: number | null;
    total_carbs_max: number | null;
    total_fat_min: number | null;
    total_fat_max: number | null;
  }>;
}

function mapClientRow(c: any, mealsByClient: Record<string, ClientMealSummary>, pauses: Record<string, string>): GymClient {
  return {
    id: c.id,
    workspaceId: c.workspace_id,
    fullName: c.full_name,
    whatsappNumber: c.whatsapp_number,
    age: c.age,
    gender: c.gender,
    weightKg: c.weight_kg,
    heightCm: c.height_cm,
    bmi: c.bmi,
    inviteSentAt: c.invite_sent_at,
    createdAt: c.created_at,
    deletedAt: c.deleted_at ?? undefined,
    sharingPausedAt: pauses[c.id],
    mealCount: mealsByClient[c.id]?.count ?? 0,
    lastMealAt: mealsByClient[c.id]?.lastAt,
    macroSummary: computeMacroWindowSummaries(mealsByClient[c.id]?.mealRows ?? [], DEFAULT_TIMEZONE),
    last7DaysMealCount: computeRollingWeekMealCount(mealsByClient[c.id]?.mealRows ?? [], DEFAULT_TIMEZONE),
    trackedBiomarkers: c.tracked_biomarkers ?? [],
    dateOfBirth: c.date_of_birth ?? undefined,
    metabolicEquationSex: c.metabolic_equation_sex ?? undefined,
    activityLevel: c.activity_level ?? undefined,
    resistanceTrainingStatus: c.resistance_training_status ?? undefined,
    dailyMovementLevel: c.daily_movement_level ?? undefined,
    weeklyModerateActivity: c.weekly_moderate_activity ?? undefined,
    strengthExerciseFrequency: c.strength_exercise_frequency ?? undefined,
    derivedActivityLevel: c.derived_activity_level ?? undefined,
    activityProfileMigrated: c.activity_profile_migrated ?? false,
    preferredUnits: c.preferred_units ?? undefined,
    nutritionGoals: c.nutrition_goals ?? [],
    targetWeightKg: c.target_weight_kg ?? undefined,
    customMacroTargets: c.custom_macro_targets ?? undefined,
    macroTargetsCustomizedAt: c.macro_targets_customized_at ?? undefined,
    goals: (c.goals ?? []).map((g: any) => ({
      id: g.id,
      goalType: g.goal_type,
      title: g.title,
      description: g.description,
      targetWeightKg: g.target_weight_kg,
      targetProteinG: g.target_protein_g,
      targetCaloriesMin: g.target_calories_min,
      targetCaloriesMax: g.target_calories_max,
      targetMealsPerDay: g.target_meals_per_day,
      deadline: g.deadline,
      status: g.status,
    })),
  };
}

async function fetchMealsByClient(
  supabase: SupabaseClient,
  clientIds: string[],
  pauses: Record<string, string>
): Promise<Record<string, ClientMealSummary>> {
  const { data: meals } = await supabase
    .from("meal_logs")
    .select(
      "client_id, logged_at, total_calories_min, total_calories_max, total_protein_min, total_protein_max, total_carbs_min, total_carbs_max, total_fat_min, total_fat_max"
    )
    .in("client_id", clientIds)
    .order("logged_at", { ascending: false });

  const mealsByClient: Record<string, ClientMealSummary> = {};
  for (const m of meals ?? []) {
    if (isHiddenByPause(m.logged_at, pauses[m.client_id])) continue;
    if (!mealsByClient[m.client_id]) {
      mealsByClient[m.client_id] = { count: 0, lastAt: m.logged_at, mealRows: [] };
    }
    mealsByClient[m.client_id].count++;
    mealsByClient[m.client_id].mealRows.push(m);
  }
  return mealsByClient;
}

/** Active (non-removed) clients for a workspace. `supabase` should be an
 * RLS-scoped client (cookie- or bearer-token-authenticated). `admin` is a
 * service-role client, used only to read whether a client has paused
 * sharing (see sharing.ts). */
export async function getClients(workspaceId: string, supabase: SupabaseClient, admin: SupabaseClient): Promise<GymClient[]> {
  const { data: clients } = await supabase
    .from("gym_clients")
    .select("*, goals:gym_client_goals(*)")
    .eq("workspace_id", workspaceId)
    .is("deleted_at", null)
    .order("created_at", { ascending: false });

  if (!clients?.length) return [];

  const pauses = await fetchSharingPauses(admin, clients);
  const mealsByClient = await fetchMealsByClient(supabase, clients.map((c: any) => c.id), pauses);
  return clients.map((c: any) => mapClientRow(c, mealsByClient, pauses));
}

/** Previously-removed clients — data preserved and viewable. */
export async function getRemovedClients(workspaceId: string, supabase: SupabaseClient, admin: SupabaseClient): Promise<GymClient[]> {
  const { data: clients } = await supabase
    .from("gym_clients")
    .select("*, goals:gym_client_goals(*)")
    .eq("workspace_id", workspaceId)
    .not("deleted_at", "is", null)
    .order("deleted_at", { ascending: false });

  if (!clients?.length) return [];

  const pauses = await fetchSharingPauses(admin, clients);
  const mealsByClient = await fetchMealsByClient(supabase, clients.map((c: any) => c.id), pauses);
  return clients.map((c: any) => mapClientRow(c, mealsByClient, pauses));
}

/** A single client's profile plus recent meals/workouts/biomarkers, scoped
 * to the authenticated trainer via the `trainer_id` match below. `admin` is
 * a service-role client, used only for the human-corrections lookup and
 * whether sharing is paused.
 * `sinceDays` bounds the meals/workouts history window (biomarkers are
 * unbounded — a trend line needs the full history). */
export async function getClientDetails(
  clientId: string,
  supabase: SupabaseClient,
  admin: SupabaseClient,
  sinceDays: number
): Promise<ClientDetails | null> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;

  const since = new Date();
  since.setDate(since.getDate() - sinceDays);

  const [clientRes, mealsRes, workoutsRes, biomarkersRes] = await Promise.all([
    supabase
      .from("gym_clients")
      .select("*, goals:gym_client_goals(*)")
      .eq("id", clientId)
      .eq("trainer_id", user.id)
      .single(),
    supabase
      .from("meal_logs")
      .select("*")
      .eq("client_id", clientId)
      .gte("logged_at", since.toISOString())
      .order("logged_at", { ascending: false }),
    supabase
      .from("workout_logs")
      .select("*")
      .eq("client_id", clientId)
      .gte("logged_at", since.toISOString())
      .order("logged_at", { ascending: false }),
    supabase
      .from("biomarker_logs")
      .select("*")
      .eq("client_id", clientId)
      .order("logged_at", { ascending: true }),
  ]);

  if (!clientRes.data) return null;
  const c = clientRes.data;
  const pauses = await fetchSharingPauses(admin, [{ id: clientId }]);
  const rawMeals = withoutPausedMeals(mealsRes.data ?? [], pauses[clientId]);
  const mealsByClient: Record<string, ClientMealSummary> = {
    [clientId]: { count: rawMeals.length, lastAt: rawMeals[0]?.logged_at, mealRows: rawMeals },
  };
  const client = mapClientRow(c, mealsByClient, pauses);

  const [corrections, signedImageUrls] = await Promise.all([
    fetchHumanCorrectionsByMealLogId(admin, rawMeals.map((m: any) => m.id)),
    // meal-photos is a private bucket (see 0040_private_meal_photos.sql) —
    // see adults.ts's identical resolution for the full rationale.
    resolveSignedMealPhotoUrls(admin, rawMeals.map((m: any) => m.image_url)),
  ]);

  const meals: MealLog[] = rawMeals.map((m: any, i: number) => ({
    id: m.id,
    clientId: m.client_id,
    mealType: m.meal_type,
    loggedAt: m.logged_at,
    foods: m.foods ?? [],
    totalCaloriesMin: m.total_calories_min ?? 0,
    totalCaloriesMax: m.total_calories_max ?? 0,
    totalProteinMin: m.total_protein_min ?? 0,
    totalProteinMax: m.total_protein_max ?? 0,
    totalCarbsMin: m.total_carbs_min ?? 0,
    totalCarbsMax: m.total_carbs_max ?? 0,
    totalFatMin: m.total_fat_min ?? 0,
    totalFatMax: m.total_fat_max ?? 0,
    totalFiberMin: m.total_fiber_min ?? 0,
    totalFiberMax: m.total_fiber_max ?? 0,
    aiSummary: m.ai_summary,
    imageUrl: signedImageUrls[i],
    humanCorrection: corrections[m.id],
  }));

  const workouts: WorkoutLog[] = (workoutsRes.data ?? []).map((w: any) => ({
    id: w.id,
    clientId: w.client_id,
    loggedAt: w.logged_at,
    description: w.description,
    workoutType: w.workout_type,
    durationMinutes: w.duration_minutes,
  }));

  const biomarkers: BiomarkerLog[] = (biomarkersRes.data ?? []).map((b: any) => ({
    id: b.id,
    clientId: b.client_id,
    loggedAt: b.logged_at,
    weightKg: b.weight_kg,
    bmi: b.bmi,
    waistCm: b.waist_cm,
    hipCm: b.hip_cm,
    waistHipRatio: b.waist_hip_ratio,
    bodyFatPct: b.body_fat_pct,
    neckCm: b.neck_cm,
    chestCm: b.chest_cm,
    bicepCm: b.bicep_cm,
    thighCm: b.thigh_cm,
    notes: b.notes,
  }));

  return { client, meals, workouts, biomarkers };
}
