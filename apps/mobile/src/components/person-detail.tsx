import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, FlatList, Linking, Modal, Platform, Pressable, Share, StyleSheet, View } from 'react-native';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { router } from 'expo-router';

import { AccessCodeCard } from './access-code-card';
import { ActivityHeatmap } from './activity-heatmap';
import { DateRangeSelector } from './date-range-selector';
import { FoodBalanceScoreCard } from './food-balance-score-card';
import { FoodPreferencesEditor } from './food-preferences-editor';
import { FoodQualityCard } from './food-quality/food-quality-card';
import { MacronutrientSummary } from './macronutrient-summary';
import { ThemedText } from './themed-text';
import { ThemedView } from './themed-view';
import { YourWinsSection } from './your-wins-section';
import { MealShareModal } from './meal-share-modal';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useFoodBalanceScore } from '@/hooks/use-food-balance-score';
import { api, type AccessCodeResult, type BiomarkerLog, type FoodBalanceProfileFields, type MealLog, type WorkoutLog } from '@/lib/api';
import { filterByDateRange, getDateRangeDayCount, DEFAULT_DASHBOARD_DATE_RANGE, recommendProteinGrams, sharingPausedNotice, type DashboardDateRange } from '@nutriai/dashboard-core';
import { NUTRITION_GOAL_LABELS } from '@/lib/goals';
import { calculateEnergyTargetRange, proteinTargetG, mapDerivedToLegacyActivityLevel, type FoodBalanceUserProfile } from '@nutriai/health-scoring';
import { buildMealShareData } from '@/lib/meal-share/types';
import { inviteStatusFor, type InviteStatus } from '@/lib/invite-status';
import { useFoodQuality } from '@/lib/food-quality';
import { viewerFor } from '@/lib/guidance-format';
import type { GuidanceResponse, GuidanceSubject } from '@/lib/guidance-types';
import { GuidanceModeSwitch, isSwitchView } from './guidance/guidance-mode-switch';
import { GuidanceScreen } from './guidance/guidance-screen';
import { GuidanceRefreshProvider, guidanceActionsFor, useGuidanceData } from './guidance/use-guidance';

function initialsFor(fullName: string): string {
  const parts = fullName.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? '')).toUpperCase();
}

interface PersonLike extends FoodBalanceProfileFields {
  fullName: string;
  /** Short-lived signed URL — undefined falls back to colored initials.
   * adults-only for now (see PersonCard's identical field). */
  photoUrl?: string;
  age?: number;
  gender?: string;
  weightKg?: number;
  heightCm?: number;
  /** adults-only — used to determine meal-share caption audience (self
   * vs. family), see @/lib/meal-share/overlay-text.ts. */
  relationshipType?: 'self' | 'family_caregiver';
  relationship?: string;
  /** adults-only — drives the "hasn't connected on WhatsApp yet" banner
   * below (mirrors the web dashboard's invite status badge/InviteCard,
   * see AdultsDashboardClient.tsx). Undefined for gym clients. */
  inviteSentAt?: string;
  inviteAcceptedAt?: string;
  lastMessageAt?: string;
  /** Set while they have sharing paused: `meals` stops at that moment. */
  sharingPausedAt?: string;
  timezone?: string;
}

// Shared by (app)/adults/[contactId].tsx and (app)/gym/[clientId].tsx —
// ported from nutriai-fresh's apps/mobile/src/components/PersonDetail.tsx,
// which is itself shared by that app's family/coach/self detail screens.
// Mirrors nutriai-fresh's main web app's ContactDashboard.tsx/
// ClientDashboard.tsx 6-section layout: (1) date range + inline goal, (2)
// Food Balance Score, (3) macronutrient summary, (4) key metric cards, (5)
// activity heatmap, (6) recent meals with a tap-to-open photo modal —
// workouts/biomarkers (gym only) inserted between (5) and (6) when present.
export function PersonDetail({
  person,
  meals,
  workouts,
  biomarkers,
  foodBalanceQuery,
  accessCode,
  foodPreferencesContactId,
  tistraWhatsAppNumber,
  onReactToMeal,
  guidance,
}: {
  person: PersonLike;
  meals: MealLog[];
  workouts?: WorkoutLog[];
  biomarkers?: BiomarkerLog[];
  foodBalanceQuery: { contactId: string } | { clientId: string };
  /** Digits-only bot number for the "stale" + self reconnect link (see
   * InviteStatusBanner below) — undefined if not configured, or for gym
   * clients (no WhatsApp invite concept there, caller doesn't pass it). */
  tistraWhatsAppNumber?: string;
  /** Temporary Access Code generation — omitted entirely (no card shown)
   * if the caller doesn't pass this, rather than defaulting to a no-op,
   * since every current caller (adults/gym detail screens) does pass it. */
  accessCode?: {
    onGenerate: (ttlHours: 1 | 24) => Promise<AccessCodeResult>;
    onRegenerate: (ttlHours: 1 | 24) => Promise<AccessCodeResult>;
    onRevoke: () => Promise<{ ok: boolean }>;
  };
  /** Adults-only "Food preferences" editor (no gym equivalent on web
   * either) — only the adults detail screen passes this. */
  foodPreferencesContactId?: string;
  /** Family-loop reactions (adults-only; the gym screen doesn't pass it).
   * First reaction on a meal sends the contact a WhatsApp "seen by
   * family" line; hidden automatically on self-tracked contacts. */
  onReactToMeal?: (mealLogId: string, emoji: '👍' | '🎉' | '❤️') => Promise<{ emoji?: string; error?: string }>;
  /** Nutrition Guidance for this person: who they are to the API, and the
   * state the screen loaded alongside the person (null when there's nothing
   * Guidance-related to show). In Guidance mode the screen shows the
   * Guidance view in place of the tracking content; otherwise the Guidance
   * mode switch leads the tracking content. */
  guidance?: { subject: GuidanceSubject; initial: GuidanceResponse | null };
}) {
  const theme = useTheme();
  const inviteStatusForPerson = inviteStatusFor(person);

  // Nutrition Guidance: the state, refetched after every Guidance action
  // (and after the switch turns it off), and the actions bound to this person.
  const guidanceSubject = guidance?.subject;
  const { data: guidanceData, refresh: refreshGuidance } = useGuidanceData(guidanceSubject, guidance ? guidance.initial : null);
  const foodQuality = useFoodQuality(
    'clientId' in foodBalanceQuery ? { kind: 'gym', id: foodBalanceQuery.clientId } : { kind: 'adults', id: foodBalanceQuery.contactId }
  );
  const subjectKind = guidanceSubject?.kind;
  const subjectId = guidanceSubject?.id;
  const guidanceActions = useMemo(
    () =>
      subjectKind && subjectId
        ? guidanceActionsFor(subjectKind === 'gym' ? { kind: 'gym', id: subjectId } : { kind: 'adults', id: subjectId })
        : undefined,
    [subjectKind, subjectId]
  );
  const guidanceViewer = viewerFor({
    fullName: person.fullName,
    isCoach: guidanceSubject?.kind === 'gym',
    relationshipType: person.relationshipType,
  });
  const guidanceView = guidanceData?.view;
  const [dateRange, setDateRange] = useState<DashboardDateRange>(DEFAULT_DASHBOARD_DATE_RANGE);
  const [modalPhoto, setModalPhoto] = useState<{ url: string; label: string; meal: MealLog } | null>(null);
  // Optimistic family-loop reaction state, seeded from the server's
  // myReaction per meal; a tap flips instantly, rolls back on failure.
  const [reactions, setReactions] = useState<Record<string, string>>(() =>
    Object.fromEntries(meals.filter((m) => m.myReaction).map((m) => [m.id, m.myReaction!]))
  );
  const reactionsEnabled = !!onReactToMeal && person.relationshipType !== 'self';

  async function handleReact(mealId: string, emoji: '👍' | '🎉' | '❤️') {
    // Capture what was showing so a failure puts it back. Deleting the key
    // instead (the previous rollback) made a failed 👍→❤️ change look like
    // the meal had never been reacted to at all, until the next refetch.
    const previous = reactions[mealId];
    setReactions((prev) => ({ ...prev, [mealId]: emoji }));
    try {
      const result = await onReactToMeal!(mealId, emoji);
      if (result.error) throw new Error(result.error);
    } catch {
      setReactions((prev) => {
        const next = { ...prev };
        if (previous === undefined) delete next[mealId];
        else next[mealId] = previous;
        return next;
      });
    }
  }
  const [sharingMeal, setSharingMeal] = useState<MealLog | null>(null);
  // iOS handoff between the photo-viewer Modal and MealShareModal. They are
  // SIBLING modals, and iOS refuses to present a second one while the first
  // is still up (React Native swallows the refusal, so "Share this meal"
  // simply did nothing on iOS — first bug found in the first simulator run).
  // Android stacks dialogs fine and keeps the share modal layered over the
  // photo, so it keeps the direct path. On iOS the meal is parked here, the
  // photo modal is dismissed, and its onDismiss (an iOS-only callback that
  // fires AFTER the dismissal animation completes — presenting any earlier
  // hits the same refusal) opens the share modal.
  const pendingShareMeal = useRef<MealLog | null>(null);
  const MEALS_PAGE_SIZE = 10;
  const [visibleMealCount, setVisibleMealCount] = useState(MEALS_PAGE_SIZE);

  // Contact avatar — adults-only (foodBalanceQuery only has contactId for
  // adults, never for gym clients). Local state so the new photo shows
  // immediately after upload without waiting for the parent screen to
  // refetch the whole contact.
  const [photoOverride, setPhotoOverride] = useState<{ contactId: string; url: string } | null>(null);
  const photoUrl =
    photoOverride && 'contactId' in foodBalanceQuery && photoOverride.contactId === foodBalanceQuery.contactId
      ? photoOverride.url
      : person.photoUrl;
  const [uploadingPhoto, setUploadingPhoto] = useState(false);

  async function handleChangePhoto() {
    if (!('contactId' in foodBalanceQuery) || uploadingPhoto) return;
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      Alert.alert('Permission needed', 'Allow photo library access to add a profile photo.');
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: true,
      aspect: [1, 1],
      quality: 0.8,
    });
    if (result.canceled || !result.assets[0]) return;
    const asset = result.assets[0];
    setUploadingPhoto(true);
    try {
      const { photoUrl: uploaded } = await api.uploadContactAvatar(
        foodBalanceQuery.contactId,
        asset.uri,
        asset.mimeType ?? 'image/jpeg'
      );
      setPhotoOverride({ contactId: foodBalanceQuery.contactId, url: uploaded });
    } catch (err) {
      Alert.alert('Upload failed', err instanceof Error ? err.message : 'Could not upload photo.');
    } finally {
      setUploadingPhoto(false);
    }
  }

  const latestBiomarker = biomarkers?.[biomarkers.length - 1];

  // Food Balance Score profile — same computation as the web dashboards, so
  // the displayed protein/calorie targets match exactly regardless of
  // platform.
  const foodBalanceProfile: FoodBalanceUserProfile | undefined = person.nutritionGoals && person.nutritionGoals.length > 0
    ? {
        goals: person.nutritionGoals,
        age: person.age,
        heightCm: person.heightCm,
        currentWeightKg: person.weightKg,
        // No separate "sex for metabolic estimate" field anymore — gender
        // (already collected) is used directly, mirroring the main web
        // app's src/lib/food-balance/adapter.ts#metabolicSexFromGender.
        metabolicEquationSex: person.gender === 'male' || person.gender === 'female' ? person.gender : undefined,
        activityLevel: person.derivedActivityLevel ? mapDerivedToLegacyActivityLevel(person.derivedActivityLevel) : person.activityLevel,
        resistanceTraining: person.resistanceTrainingStatus,
        strengthExerciseFrequency: person.strengthExerciseFrequency,
        targetWeightKg: person.targetWeightKg,
      }
    : undefined;

  // Single fetch of the /food-balance-score response, shared by this
  // dashboard's own activeMacroTargets AND the FoodBalanceScoreCard/
  // YourWinsSection sections below (passed down as props) — those two
  // used to each independently call this same endpoint too, tripling its
  // DB queries/scoring work per screen view. Falls back to the older
  // protein/calorie-only heuristics while loading.
  const { result: foodBalanceResult, loading: foodBalanceLoading } = useFoodBalanceScore(foodBalanceQuery);
  const activeMacroTargets = foodBalanceResult?.activeMacroTargets;

  const recommendedProteinG = recommendProteinGrams({
    weightKg: person.weightKg,
    heightCm: person.heightCm,
    age: person.age,
    gender: person.gender,
  });
  const proteinRange = foodBalanceProfile ? proteinTargetG(foodBalanceProfile) : null;
  const fallbackProteinTarget = proteinRange ? Math.round((proteinRange.lower + proteinRange.upper) / 2) : recommendedProteinG;
  const isRecommendedProtein = !proteinRange && !activeMacroTargets;
  const energyRange = foodBalanceProfile ? calculateEnergyTargetRange(foodBalanceProfile, foodBalanceProfile.goals) : null;
  const fallbackCalTarget = energyRange ? Math.round(energyRange.lowerKcal) : undefined;

  const proteinTarget = activeMacroTargets ? activeMacroTargets.protein.target : fallbackProteinTarget;
  const calTarget = activeMacroTargets ? activeMacroTargets.calories.target : fallbackCalTarget;
  const carbTarget = activeMacroTargets?.carbs.target;
  const fatTarget = activeMacroTargets?.fat.target;
  const fiberTarget = activeMacroTargets?.fiber.target;

  const mealsInRange = filterByDateRange(meals, dateRange);
  const daysLogged = new Set(mealsInRange.map((m) => m.loggedAt.slice(0, 10))).size;
  const earliestMealAt = meals.length ? new Date(Math.min(...meals.map((m) => new Date(m.loggedAt).getTime()))) : undefined;
  const rangeDays = getDateRangeDayCount(dateRange, new Date(), earliestMealAt);
  const avgProtein = Math.round(mealsInRange.reduce((s, m) => s + (m.totalProteinMin + m.totalProteinMax) / 2, 0) / rangeDays);
  const avgCalories = Math.round(mealsInRange.reduce((s, m) => s + (m.totalCaloriesMin + m.totalCaloriesMax) / 2, 0) / rangeDays);

  // Health-markers completeness nudge — see the identical check in the web
  // app's ProfileDashboard.tsx.
  const missingHealthFields = [
    !person.age && 'age',
    !person.gender && 'gender',
    !person.weightKg && 'weight',
    !person.heightCm && 'height',
    !person.derivedActivityLevel && (!person.activityLevel || person.activityLevel === 'unknown') && 'activity level',
  ].filter((f): f is string => Boolean(f));
  const editHref = 'clientId' in foodBalanceQuery ? `/gym/edit/${foodBalanceQuery.clientId}` : `/adults/edit/${foodBalanceQuery.contactId}`;

  // Once the user has interacted with (saved) a food preference at least
  // once, the editor moves into the edit-contact screen instead — see the
  // identical dashboard-vs-edit-modal split in the web app's ContactPage/
  // EditContactModal. `null` (not yet loaded) hides the editor, same as
  // this component's other self-fetching cards.
  const [hasInteractedWithFoodPreferences, setHasInteractedWithFoodPreferences] = useState<boolean | null>(null);
  useEffect(() => {
    if (!foodPreferencesContactId) return;
    let cancelled = false;
    api
      .getAdultsFoodPreferences(foodPreferencesContactId)
      .then((profile) => !cancelled && setHasInteractedWithFoodPreferences(profile.last_updated_at != null))
      .catch(() => !cancelled && setHasInteractedWithFoodPreferences(true));
    return () => {
      cancelled = true;
    };
  }, [foodPreferencesContactId]);

  // The Guidance mode switch: hidden on a 404, and when Guidance is
  // unavailable or off in this environment.
  const guidanceSwitch = (tone: 'guidance' | 'tracking') =>
    guidanceSubject && isSwitchView(guidanceView) ? (
      <GuidanceModeSwitch
        view={guidanceView}
        tone={tone}
        personName={guidanceViewer.kind === 'self' ? undefined : guidanceViewer.name}
        onTurnOn={() =>
          router.push(
            (guidanceSubject.kind === 'gym'
              ? `/gym/guidance/${guidanceSubject.id}`
              : `/adults/guidance/${guidanceSubject.id}`) as never
          )
        }
        onTurnOff={guidanceActions?.turnOff}
        onChanged={refreshGuidance}
      />
    ) : null;

  const inviteBanner =
    'contactId' in foodBalanceQuery && inviteStatusForPerson !== 'connected' ? (
      <InviteStatusBanner
        contactId={foodBalanceQuery.contactId}
        personName={person.fullName}
        isSelf={person.relationshipType === 'self'}
        status={inviteStatusForPerson}
        tistraWhatsAppNumber={tistraWhatsAppNumber}
      />
    ) : null;

  // In Guidance mode the Guidance view replaces the tracking content: its
  // Today and Progress tabs would only repeat the summaries and charts below.
  if (guidanceView?.kind === 'active' && guidanceData?.dashboard) {
    return (
      <GuidanceRefreshProvider value={refreshGuidance}>
        <GuidanceScreen
          guidance={guidanceData.dashboard}
          viewer={guidanceViewer}
          firstName={person.fullName.trim().split(/\s+/)[0] ?? person.fullName}
          actions={guidanceActions}
          header={guidanceSwitch('guidance')}
          notice={inviteBanner}
          footer={
            accessCode && person.relationshipType !== 'self' ? (
              <AccessCodeCard personName={person.fullName} {...accessCode} guidance />
            ) : undefined
          }
          foodQuality={<FoodQualityCard view={foodQuality.view} send={foodQuality.send} onChanged={foodQuality.refresh} tone="guidance" />}
          onRefresh={async () => {
            await Promise.all([refreshGuidance(), foodQuality.refresh()]);
          }}
        />
      </GuidanceRefreshProvider>
    );
  }

  return (
    <>
      <FlatList
        data={meals.slice(0, visibleMealCount)}
        keyExtractor={(m) => m.id}
        contentContainerStyle={styles.list}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        ListHeaderComponent={
          <View style={styles.sections}>
            {/* Guidance mode's switch leads the page, as the off state of
                the same switch the Guidance view shows at its top. */}
            {guidanceSwitch('tracking')}

            {person.sharingPausedAt && (
              <ThemedView type="backgroundElement" style={styles.card}>
                <ThemedText type="small">
                  {sharingPausedNotice(person.fullName.trim().split(/\s+/)[0], person.sharingPausedAt, person.timezone)}
                </ThemedText>
              </ThemedView>
            )}

            {/* Highest-priority item on this page until connected — mirrors
                the web dashboard's invite status badge/InviteCard (see
                AdultsDashboardClient.tsx). Shown for "self" too (that
                contact still needs its own WhatsApp number connected, same
                as any other) — never shown for gym clients (no WhatsApp
                invite concept there). Two distinct states, not one: "never
                connected" (inviteAcceptedAt unset) vs "connected but gone
                quiet" (accepted, but no message in the last 24h — past
                WhatsApp's own customer-service window, so meal reminders
                stop being delivered even though the contact is a genuine,
                active user — see inviteStatusFor's own doc comment). */}
            {inviteBanner}

            <View>
              {'contactId' in foodBalanceQuery && (
                <Pressable onPress={handleChangePhoto} disabled={uploadingPhoto} style={styles.avatarRow}>
                  {photoUrl ? (
                    <Image
                      source={{ uri: photoUrl }}
                      style={styles.avatarLarge}
                      contentFit="cover"
                      alt={`${person.fullName}'s photo`}
                    />
                  ) : (
                    <View style={[styles.avatarLarge, { backgroundColor: theme.backgroundSelected }]}>
                      <ThemedText type="default" style={styles.avatarLargeText}>
                        {initialsFor(person.fullName)}
                      </ThemedText>
                    </View>
                  )}
                  <ThemedText type="link" style={styles.avatarLink}>
                    {uploadingPhoto ? 'Uploading…' : photoUrl ? 'Change photo' : 'Add photo'}
                  </ThemedText>
                </Pressable>
              )}

              <ThemedText type="title" style={styles.name}>
                {person.fullName}
              </ThemedText>
              <ThemedText type="default" themeColor="textSecondary" style={styles.subtitle}>
                {[person.age && `${person.age}y`, person.gender].filter(Boolean).join(' · ') || 'No profile details yet'}
              </ThemedText>

              {missingHealthFields.length > 0 && (
                <Pressable style={styles.healthNudge} onPress={() => router.push(editHref as any)}>
                  <ThemedText type="small" style={styles.healthNudgeText}>
                    Add {missingHealthFields.join(', ')} so Tistra can give more accurate insights.
                  </ThemedText>
                  <ThemedText type="small" style={styles.healthNudgeLink}>
                    Add details
                  </ThemedText>
                </Pressable>
              )}

              <DateRangeSelector value={dateRange} onChange={setDateRange} />
              <ThemedView type="backgroundSelected" style={styles.goalPill}>
                <ThemedText type="small" style={styles.goalPillText}>
                  🎯 {person.nutritionGoals && person.nutritionGoals.length > 0
                    ? person.nutritionGoals.map((g) => NUTRITION_GOAL_LABELS[g] ?? g).join(', ')
                    : 'No goal set yet'}
                </ThemedText>
              </ThemedView>
            </View>

            <FoodBalanceScoreCard {...foodBalanceQuery} result={foodBalanceResult} loading={foodBalanceLoading} />

            <FoodQualityCard view={foodQuality.view} send={foodQuality.send} onChanged={foodQuality.refresh} tone="tracking" />

            <YourWinsSection {...foodBalanceQuery} result={foodBalanceResult} loading={foodBalanceLoading} />

            <MacronutrientSummary
              meals={mealsInRange}
              days={rangeDays}
              targets={{ calories: calTarget, protein: proteinTarget, carbs: carbTarget, fat: fatTarget, fiber: fiberTarget }}
            />

            <View style={styles.healthRow}>
              <HealthCard
                icon="🍽️"
                label="Meals logged"
                value={String(mealsInRange.length)}
                sub={`${daysLogged} of ${rangeDays} days`}
                ok={rangeDays > 1 ? daysLogged / rangeDays >= 0.7 : undefined}
              />
              <HealthCard
                icon="🌱"
                label="Avg protein/day"
                value={avgProtein > 0 ? `${avgProtein}g` : '—'}
                sub={`target: ${proteinTarget}g${isRecommendedProtein ? ' (recommended)' : ''}`}
                ok={avgProtein >= proteinTarget * 0.8}
              />
              <HealthCard
                icon="🔥"
                label="Avg calories/day"
                value={avgCalories > 0 ? String(avgCalories) : '—'}
                sub={calTarget ? `target: ≥${calTarget}` : 'kcal'}
                ok={calTarget ? avgCalories >= calTarget * 0.8 : undefined}
              />
            </View>

            <View>
              <ThemedText type="small" themeColor="textSecondary" style={styles.sectionLabel}>
                Meal activity – last 30 days
              </ThemedText>
              <ActivityHeatmap meals={meals} />
            </View>

            {latestBiomarker && (
              <View>
                <ThemedText type="small" themeColor="textSecondary" style={styles.sectionLabel}>
                  Latest measurements
                </ThemedText>
                <ThemedText type="default">
                  {[
                    latestBiomarker.weightKg != null ? `${latestBiomarker.weightKg}kg` : null,
                    latestBiomarker.bmi != null ? `BMI ${latestBiomarker.bmi.toFixed(1)}` : null,
                    latestBiomarker.bodyFatPct != null ? `${latestBiomarker.bodyFatPct}% body fat` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </ThemedText>
              </View>
            )}

            {workouts && workouts.length > 0 && (
              <View>
                <ThemedText type="small" themeColor="textSecondary" style={styles.sectionLabel}>
                  Recent workouts
                </ThemedText>
                {workouts.slice(0, 5).map((w) => (
                  <View key={w.id} style={styles.workoutRow}>
                    <ThemedText type="small">
                      {w.workoutType ?? w.description ?? 'Workout'}
                      {w.durationMinutes ? ` · ${w.durationMinutes}min` : ''}
                    </ThemedText>
                    <ThemedText type="small" themeColor="textSecondary">
                      {new Date(w.loggedAt).toLocaleDateString()}
                    </ThemedText>
                  </View>
                ))}
              </View>
            )}

            <ThemedText type="small" themeColor="textSecondary" style={styles.sectionLabel}>
              Recent meals
            </ThemedText>
          </View>
        }
        ListFooterComponent={
          <View style={styles.sections}>
            {visibleMealCount < meals.length && (
              <Pressable
                onPress={() => setVisibleMealCount((c) => c + MEALS_PAGE_SIZE)}
                style={[styles.showMoreButton, { borderColor: theme.backgroundSelected }]}
              >
                <ThemedText type="small" themeColor="textSecondary" style={styles.showMoreButtonText}>
                  Show more
                </ThemedText>
              </Pressable>
            )}

            {/* Never shown for a "self" contact — there's no separate person to
                share a view-only link with; the caregiver's own login already
                is that view. Mirrors the web app's identical guard (see
                src/app/(adults)/adults/dashboard/contacts/[contactId]/page.tsx). */}
            {accessCode && person.relationshipType !== 'self' && <AccessCodeCard personName={person.fullName} {...accessCode} />}

            {foodPreferencesContactId && hasInteractedWithFoodPreferences === false && (
              <FoodPreferencesEditor contactId={foodPreferencesContactId} />
            )}
          </View>
        }
        ListEmptyComponent={
          <ThemedText type="small" themeColor="textSecondary" style={styles.empty}>
            No meals logged yet.
          </ThemedText>
        }
        renderItem={({ item }) => (
          <ThemedView type="backgroundElement" style={styles.card}>
            <View style={styles.rowBetween}>
              <ThemedText type="smallBold">{item.mealType}</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {new Date(item.loggedAt).toLocaleDateString()}
              </ThemedText>
            </View>
            {item.imageUrl && (
              <Pressable onPress={() => setModalPhoto({ url: item.imageUrl!, label: item.mealType, meal: item })}>
                <Image
                  source={{ uri: item.imageUrl }}
                  style={styles.mealPhoto}
                  contentFit="cover"
                  alt={`Photo of ${item.mealType}`}
                />
              </Pressable>
            )}
            {item.aiSummary && (
              <ThemedText type="small" themeColor="textSecondary">
                {item.aiSummary}
              </ThemedText>
            )}
            <ThemedText type="small" themeColor="textSecondary">
              {Math.round((item.totalProteinMin + item.totalProteinMax) / 2)}g protein · {Math.round((item.totalCaloriesMin + item.totalCaloriesMax) / 2)} kcal
            </ThemedText>
            {item.coachingSuggestion && (
              <ThemedText type="small" style={{ color: '#059669' }}>
                🌱 {item.coachingSuggestion}
              </ThemedText>
            )}
            {reactionsEnabled && (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 }}>
                {(['👍', '🎉', '❤️'] as const).map((emoji) => {
                  const active = reactions[item.id] === emoji;
                  return (
                    <Pressable
                      key={emoji}
                      onPress={() => handleReact(item.id, emoji)}
                      accessibilityRole="button"
                      accessibilityLabel={`React ${emoji} to this meal`}
                      style={{
                        paddingHorizontal: 8, paddingVertical: 4, borderRadius: 999, borderWidth: 1,
                        borderColor: active ? '#5715CE' : 'transparent',
                        backgroundColor: active ? 'rgba(87,21,206,0.12)' : 'rgba(128,128,128,0.08)',
                        opacity: active ? 1 : 0.65,
                      }}
                    >
                      <ThemedText style={{ fontSize: 13, lineHeight: 16 }}>{emoji}</ThemedText>
                    </Pressable>
                  );
                })}
                {reactions[item.id] && (
                  <ThemedText type="small" themeColor="textSecondary" style={{ fontSize: 11 }}>
                    sent on WhatsApp
                  </ThemedText>
                )}
              </View>
            )}
          </ThemedView>
        )}
      />

      <Modal
        visible={!!modalPhoto}
        transparent
        animationType="fade"
        onRequestClose={() => setModalPhoto(null)}
        // iOS-only (never fires on Android): completes the share handoff
        // started in the "Share this meal" press above.
        onDismiss={() => {
          if (pendingShareMeal.current) {
            setSharingMeal(pendingShareMeal.current);
            pendingShareMeal.current = null;
          }
        }}
      >
        <Pressable style={styles.modalBackdrop} onPress={() => setModalPhoto(null)}>
          {modalPhoto && (
            <Image
              source={{ uri: modalPhoto.url }}
              style={styles.modalImage}
              contentFit="contain"
              alt={`Photo of ${modalPhoto.label}`}
            />
          )}
          {modalPhoto && (
            <Pressable
              onPress={(e) => {
                e.stopPropagation();
                if (Platform.OS === 'ios') {
                  pendingShareMeal.current = modalPhoto.meal;
                  setModalPhoto(null);
                } else {
                  setSharingMeal(modalPhoto.meal);
                }
              }}
              style={[styles.shareMealButton, { backgroundColor: theme.primary }]}
            >
              <ThemedText type="small" style={styles.shareMealButtonText}>
                Share this meal
              </ThemedText>
            </Pressable>
          )}
        </Pressable>
      </Modal>

      <MealShareModal
        meal={sharingMeal ? buildMealShareData(sharingMeal) : null}
        visible={!!sharingMeal}
        onClose={() => setSharingMeal(null)}
        audience={'clientId' in foodBalanceQuery ? 'coach' : person.relationshipType === 'self' ? 'self' : 'family'}
        relationship={person.relationship}
        gender={person.gender}
      />
    </>
  );
}

/** "Hasn't connected on WhatsApp yet" banner + resend action — see the
 * doc comment where this is rendered above for why this exists at all.
 * Only ever shown when inviteAcceptedAt is falsy (caller's condition), so
 * this component itself doesn't need to re-check that. */
function InviteStatusBanner({
  contactId,
  personName,
  isSelf,
  status,
  tistraWhatsAppNumber,
}: {
  contactId: string;
  personName: string;
  isSelf: boolean;
  status: Exclude<InviteStatus, 'connected'>;
  tistraWhatsAppNumber?: string;
}) {
  const theme = useTheme();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const firstName = personName.split(' ')[0];

  async function handleSend() {
    if (status === 'stale' && isSelf) {
      // Already linked — just needs any message to reopen WhatsApp's 24h
      // window, so a plain chat link is enough (no JOIN command/invite
      // token involved, unlike the "never connected" case below).
      if (tistraWhatsAppNumber) await Linking.openURL(`https://wa.me/${tistraWhatsAppNumber}`);
      return;
    }
    setSending(true);
    setError(null);
    try {
      const invite = await api.getFamilyInvite(contactId);
      if (isSelf) {
        // Not connected yet, self: there's no one to "share" this with —
        // it's the same person, on the same phone. invite.link points
        // straight at the bot's own number with the JOIN command
        // prefilled (unlike shareLink, a recipient-less wa.me meant for
        // the OS share sheet to pick a WhatsApp CONTACT — the exact bug
        // reported: opening WhatsApp and being asked to choose who to
        // send the invite to, with no sensible answer here).
        await Linking.openURL(invite.link);
      } else if (invite.shareLink) {
        await Share.share({ message: invite.shareMessage ?? invite.shareLink });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create an invite right now.');
    } finally {
      setSending(false);
    }
  }

  return (
    <ThemedView type="backgroundElement" style={inviteBannerStyles.card}>
      <ThemedText type="smallBold">{status === 'stale' ? 'Meal reminders paused' : 'Not connected yet'}</ThemedText>
      <ThemedText type="small" themeColor="textSecondary" style={inviteBannerStyles.description}>
        {status === 'stale'
          ? isSelf
            ? "More than 24 hours have passed since you've interacted with WhatsApp — meal reminders won't be sent until you do."
            : `More than 24 hours have passed since ${firstName} interacted with WhatsApp — meal reminders won't be sent until they do.`
          : isSelf
            ? "You haven't connected your own WhatsApp number yet — tap below to open a chat with Tistra Health and get started."
            : `${firstName} hasn't opened the WhatsApp invite yet — send it again so they can start sharing meal photos.`}
      </ThemedText>
      <Pressable
        onPress={handleSend}
        disabled={sending}
        style={[inviteBannerStyles.button, { backgroundColor: theme.primary, opacity: sending ? 0.6 : 1 }]}
      >
        <ThemedText type="small" style={inviteBannerStyles.buttonText}>
          {sending
            ? 'Sending…'
            : status === 'stale'
              ? isSelf
                ? 'Open WhatsApp'
                : `Remind ${firstName}`
              : isSelf
                ? 'Open WhatsApp to get started'
                : 'Send invite via WhatsApp'}
        </ThemedText>
      </Pressable>
      {error && (
        <ThemedText type="small" style={inviteBannerStyles.error}>
          {error}
        </ThemedText>
      )}
    </ThemedView>
  );
}

const inviteBannerStyles = StyleSheet.create({
  card: { borderRadius: Spacing.two, padding: Spacing.three, gap: Spacing.two },
  description: {},
  button: { borderRadius: Spacing.two, paddingVertical: Spacing.two, alignItems: 'center' },
  buttonText: { color: '#fff', fontWeight: '700' },
  error: { color: '#D92D20' },
});

function HealthCard({
  icon,
  label,
  value,
  sub,
  ok,
}: {
  icon: string;
  label: string;
  value: string;
  sub?: string;
  ok?: boolean;
}) {
  const theme = useTheme();
  const goodColor = { bg: '#E6F4EA', text: '#256B3A' };
  const supportColor = { bg: '#FBEAEA', text: '#9B4A44' };
  const palette = ok === true ? goodColor : ok === false ? supportColor : null;

  return (
    <View style={[healthCardStyles.card, { backgroundColor: palette?.bg ?? theme.backgroundElement }]}>
      <ThemedText type="default" style={healthCardStyles.icon}>
        {icon}
      </ThemedText>
      <ThemedText type="default" style={[healthCardStyles.value, palette && { color: palette.text }]}>
        {value}
      </ThemedText>
      <ThemedText type="small" themeColor="textSecondary" style={[healthCardStyles.label, palette && { color: palette.text }]}>
        {label}
      </ThemedText>
      {sub && (
        <ThemedText type="small" themeColor="textSecondary" style={[healthCardStyles.sub, palette && { color: palette.text }]}>
          {sub}
        </ThemedText>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { padding: Spacing.three, paddingBottom: Spacing.four },
  sections: { gap: Spacing.four, marginBottom: Spacing.two },
  avatarRow: { alignItems: 'center', marginBottom: Spacing.two },
  avatarLarge: { width: 88, height: 88, borderRadius: 44, alignItems: 'center', justifyContent: 'center', marginBottom: Spacing.half },
  avatarLargeText: { fontWeight: '700', fontSize: 28 },
  avatarLink: { fontSize: 14 },
  name: { fontSize: 24, lineHeight: 30, marginBottom: Spacing.half },
  subtitle: { marginBottom: Spacing.three },
  goalPill: { alignSelf: 'flex-start', borderRadius: Spacing.four, paddingHorizontal: Spacing.three, paddingVertical: Spacing.one, marginTop: Spacing.two },
  healthNudge: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.two, backgroundColor: '#FEF3C7', borderRadius: Spacing.two, padding: Spacing.two, marginTop: Spacing.two },
  healthNudgeText: { flex: 1, color: '#92400E' },
  healthNudgeLink: { color: '#92400E', fontWeight: '700' },
  goalPillText: { fontWeight: '700' },
  showMoreButton: { width: '100%', paddingVertical: Spacing.two, borderRadius: Spacing.two, borderWidth: 1, alignItems: 'center' },
  showMoreButtonText: { fontWeight: '600' },
  healthRow: { flexDirection: 'row', gap: Spacing.two },
  sectionLabel: { textTransform: 'uppercase', letterSpacing: 0.5, fontWeight: '700', marginBottom: Spacing.two },
  workoutRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: Spacing.one },
  card: { borderRadius: Spacing.two, padding: Spacing.three, gap: Spacing.half, marginBottom: Spacing.two },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between' },
  mealPhoto: { width: '100%', height: 160, borderRadius: Spacing.two, marginVertical: Spacing.two },
  empty: { textAlign: 'center', marginTop: Spacing.four },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.9)', alignItems: 'center', justifyContent: 'center' },
  modalImage: { width: '100%', height: '80%' },
  shareMealButton: { marginTop: Spacing.three, borderRadius: Spacing.two, paddingVertical: Spacing.two, paddingHorizontal: Spacing.four },
  shareMealButtonText: { color: '#ffffff', fontWeight: '700' },
});

const healthCardStyles = StyleSheet.create({
  card: { flex: 1, borderRadius: Spacing.two, padding: Spacing.two },
  icon: { fontSize: 18, marginBottom: Spacing.one },
  value: { fontWeight: '700' },
  label: { marginTop: Spacing.half },
  sub: { fontSize: 10, marginTop: Spacing.half },
});
