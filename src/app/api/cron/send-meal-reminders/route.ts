
import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { sendTextMessage, sendTemplateMessage, normalizePhone } from "@/lib/whatsapp/client";
import { isReminderDue, getLocalDateAndTime } from "@/lib/reminders/schedule";
import { buildReminderMessage, reminderDisplayName, mealSlotForTime } from "@/lib/reminders/messages";
import { pickWeeklyWhatsAppWin, buildWeeklyWinsWhatsAppLine } from "@/lib/share-cards/weekly-summary";
import { getProductDomain } from "@/lib/product/resolve-product";
import type { ShareCardMealInput } from "@/lib/share-cards/triggers";
import { sendTrialReminderEmail } from "@/lib/billing/trial-reminder-email";
import { TODAYS_FOCUS_ENABLED, isTodaysFocusTestAccount, isMealSpecificRecommendationsEnabledFor } from "@/lib/billing/feature-flags";
import { fetchTodaysFocusInputs } from "@/lib/food-balance/todays-focus-data";
import {
  generateRecommendationCandidates,
  rankRecommendationCandidates,
  applyRepetitionAndFeedbackRules,
  renderTodayFocusMessage,
  recentLocalDates,
  type TodaysFocusCandidate,
} from "@/lib/food-balance/todays-focus";
import { buildMealNutritionHistory } from "@/lib/food-balance/meal-nutrient-recommendations";
// SDK-free by design (plain fetch) — this route must stay clear of the
// Gemini SDK for bundle-size reasons; see the note at the top of this file.
import { upgradeTodaysFocusCopy } from "@/lib/rag/todays-focus-copy";
import { readTodaysMealRecommendationClaim, computeFreshMealRecommendation } from "@/lib/food-balance/daily-meal-recommendation";
import { calculateMacroTargets } from "@nutriai/health-scoring";
// Safe to import (unlike food-analyzer.ts): a pure predicate module with no
// Gemini SDK dependency — see its own module doc.
import {
  notifyCaregiverOfFamilyMeal,
  type FamilyMealContact,
} from "@/lib/notifications/family-meal";
import { pruneDeadPushTokens } from "@/lib/notifications/push";
import { analysisHasFoodContent } from "@/lib/ai/meal-content";
import { GUIDANCE_ENABLED } from "@/lib/billing/feature-flags";
import { loadReleaseState } from "@/lib/guidance/release";
import { classifySavedMeal } from "@/lib/food-quality/record";
import { afterMealSaved } from "@/lib/nutrients/pipeline";
import { formatBalanceLine, formatGuidanceReminder, loadWhatsAppGuidance, totalsToday } from "@/lib/guidance/whatsapp";

// Deliberately not imported from @/lib/ai/food-analyzer — that module pulls
// in the whole @google/generative-ai SDK at module scope (needed for real
// photo analysis), which would meaningfully bloat this route's Worker
// bundle for two trivial helpers this route doesn't otherwise need. See
// food-analyzer.ts's own resolveMealLabel/formatMealLabel for the
// canonical versions this mirrors.
type MealTypeLabel = "breakfast" | "lunch" | "dinner" | "snack" | "drink" | "tea" | "coffee" | "wine" | "juice" | "other";
const DRINK_TYPES = new Set<MealTypeLabel>(["drink", "tea", "coffee", "wine", "juice"]);

function defaultMealTypeByTime(date: Date, timezone?: string): MealTypeLabel {
  const hour = Number(
    new Intl.DateTimeFormat("en-US", { hour: "numeric", hour12: false, timeZone: timezone || "Asia/Kolkata" }).format(date)
  );
  if (hour >= 5 && hour < 10.5) return "breakfast";
  if (hour >= 10.5 && hour < 15.5) return "lunch";
  if (hour >= 15.5 && hour < 18.5) return "snack";
  if (hour >= 18.5 && hour < 22.5) return "dinner";
  return "snack";
}

function resolveStaleMealLabel(mealType: MealTypeLabel, now: Date, timezone?: string): MealTypeLabel {
  if (DRINK_TYPES.has(mealType)) return mealType;
  return defaultMealTypeByTime(now, timezone);
}

function formatStaleMealLabel(mealType: MealTypeLabel): string {
  if (mealType === "other") return "meal";
  return mealType.charAt(0).toUpperCase() + mealType.slice(1);
}

// A reminder is, by definition, a business-initiated message to someone who
// likely HASN'T messaged recently — so it will usually fall outside
// WhatsApp's 24-hour free-form-reply window and get silently rejected by
// the Graph API (same constraint documented at length in src/lib/invites).
// Mirrors the WHATSAPP_INVITE_TEMPLATE_NAME fallback pattern in
// sendContactInvite (adults dashboard actions.ts): prefer an approved
// template once one exists, fall back to free-form (works only within the
// 24h window) until then.
/** Second template variable when there's no Today's Focus line this
 * morning — Meta rejects template sends with empty parameters, so the slot
 * always carries something coaching-shaped. */
const REMINDER_TEMPLATE_FOCUS_FALLBACK =
  "Aim for a protein source and some vegetables or fruit in your meals today.";

/** `guidance` is set when Nutrition Guidance is on for this person: the
 * reminder then says what's left for today instead of coaching, in the
 * template's second slot or as the free-form message. */
async function sendReminder(
  to: string,
  displayName: string,
  reminderTime: string,
  todaysFocusLine?: string,
  guidance?: { balanceLine: string; freeForm: string }
): Promise<void> {
  const templateName = process.env.WHATSAPP_REMINDER_TEMPLATE_NAME;
  if (templateName) {
    // The approved template (tistra_meal_reminder) has TWO body variables:
    // {{1}} the display name, {{2}} a coaching line — designed that way
    // precisely so the per-morning Today's Focus survives the template
    // path (a fixed-body template would silently drop it). Any template
    // configured here MUST accept exactly these two parameters.
    await sendTemplateMessage(to, templateName, process.env.WHATSAPP_REMINDER_TEMPLATE_LANGUAGE ?? "en", [
      displayName,
      guidance?.balanceLine ?? todaysFocusLine ?? REMINDER_TEMPLATE_FOCUS_FALLBACK,
    ]);
  } else if (guidance) {
    await sendTextMessage(to, guidance.freeForm);
  } else {
    const base = buildReminderMessage(displayName, reminderTime);
    await sendTextMessage(to, todaysFocusLine ? `${base}\n\n${todaysFocusLine}` : base);
  }
}

// ---- Today's Focus: morning recommendation appended to the breakfast
// reminder (see src/lib/food-balance/todays-focus.ts for the deterministic
// engine this calls into). Folded directly into this route rather than a
// new file/route — same Worker bundle-size reasoning as every other job in
// this file (see this file's other comments on the 25 MiB Cloudflare Pages
// Functions limit). The heavier calculateFoodBalanceScore pipeline is
// deliberately NOT used here (see todays-focus.ts's module doc) — only the
// lightweight generate.ts-style building blocks, which this route already
// has no problem affording (mapMealLogToFoodBalanceInput/
// mapRowToFoodBalanceProfile pull in @nutriai/dashboard-core and
// @nutriai/health-scoring's pure calculation code, not the Gemini SDK).

const TODAYS_FOCUS_ANALYSIS_WINDOW_DAYS = 7;

interface TodaysFocusEligibility {
  contactId: string;
  contactType: "adults_contact" | "gym_client";
  workspaceId: string;
  ownerEmail: string | null;
  timezone: string;
  todaysFocusEnabled: boolean;
  todaysFocusFrequency: "daily" | "weekdays" | "meaningful_only";
  todaysFocusStyle: "concise" | "explanatory";
}

/** Resolves whether Today's Focus should even be attempted for this
 * contact this morning — the feature flag/allowlist gate, the per-contact
 * opt-out, and the weekday-only frequency option. The "meaningful_only"
 * frequency option is checked later, once a candidate is actually known
 * (see buildTodaysFocusLine), since "is this meaningful" is a property of
 * the generated recommendation, not something knowable up front. */
function isTodaysFocusDue(elig: TodaysFocusEligibility, localDate: string): boolean {
  if (!TODAYS_FOCUS_ENABLED && !isTodaysFocusTestAccount(elig.ownerEmail)) return false;
  if (!elig.todaysFocusEnabled) return false;
  if (elig.todaysFocusFrequency === "weekdays") {
    const weekday = new Date(`${localDate}T12:00:00Z`).getUTCDay(); // 0=Sun..6=Sat; local date is a plain calendar date, time-of-day irrelevant to weekday
    if (weekday === 0 || weekday === 6) return false;
  }
  return true;
}

/** Builds and persists this morning's Today's Focus recommendation for one
 * contact, returning the rendered message line to append to their
 * breakfast reminder (or undefined if none is due/eligible/meaningful) and
 * the row id to mark 'sent'/'failed' against once the WhatsApp send
 * itself completes. Never throws — a failure here should never block the
 * underlying breakfast reminder from sending. */
async function buildTodaysFocusLine(
  db: ReturnType<typeof createServiceClient>,
  elig: TodaysFocusEligibility,
  localDate: string
): Promise<{ line: string; recommendationId?: string } | undefined> {
  try {
    if (!isTodaysFocusDue(elig, localDate)) return undefined;

    const { meals, dietaryProfile, profile, goal, history } = await fetchTodaysFocusInputs(db, elig.contactId, elig.contactType);

    // Meal-specific engine (behind meal_specific_nutrition_recommendations)
    // — tried first so this and Food Balance Score never pick different
    // meals/nutrients for the same person on the same day. Reads today's
    // claim if Food Balance already computed one; computes+inserts its own
    // otherwise, with the SAME is_scheduled/delivery_status lifecycle the
    // generic pipeline below already uses (see this route's own
    // idempotency comment on the unique-violation branch further down —
    // getOrComputeDailyMealRecommendation is deliberately NOT used here
    // since it marks delivery_status='sent' immediately, which is correct
    // for a dashboard view but wrong for a WhatsApp message that hasn't
    // actually sent yet).
    if (isMealSpecificRecommendationsEnabledFor(elig.contactId, elig.ownerEmail)) {
      const mealHistory = buildMealNutritionHistory(meals, elig.timezone, localDate);
      const existingClaim = await readTodaysMealRecommendationClaim(db, elig.contactId, elig.contactType, localDate, mealHistory, dietaryProfile, goal);
      if (existingClaim) {
        // Already claimed (almost certainly by Food Balance Score earlier
        // today) — reuse its wording as-is rather than inserting a second
        // row, which the shared-claim unique index wouldn't allow anyway.
        // Delivery status for that original row is left alone; this send
        // isn't tracked against it (a minor fidelity gap, acceptable since
        // the recommendation itself is still accurately delivered).
        return { line: existingClaim.todayFocusText };
      }

      const macroTargets = profile ? calculateMacroTargets(profile) : undefined;
      const mealSpecific = await computeFreshMealRecommendation(
        db,
        elig.contactId,
        elig.contactType,
        mealHistory,
        macroTargets ? { protein: macroTargets.protein.target, fiber: macroTargets.fiber.target, calories: macroTargets.calories.target } : {},
        localDate,
        dietaryProfile,
        goal
      );

      if (mealSpecific) {
        const { data: inserted, error: insertError } = await db
          .from("todays_focus_recommendations")
          .insert({
            contact_id: elig.contactId,
            contact_type: elig.contactType,
            workspace_id: elig.workspaceId,
            local_date: localDate,
            timezone: elig.timezone,
            category: mealSpecific.candidate.category,
            nutrient: mealSpecific.candidate.nutrient,
            meal_type: mealSpecific.candidate.mealType ?? null,
            issue_type: mealSpecific.candidate.issueType,
            evidence_type: mealSpecific.candidate.evidenceType,
            priority_score: mealSpecific.candidate.score ?? 0,
            confidence: mealSpecific.confidence,
            analysis_window_days: TODAYS_FOCUS_ANALYSIS_WINDOW_DAYS,
            supporting_metrics: mealSpecific.candidate.supportingMetrics,
            goal: goal ?? null,
            message_variant: `${mealSpecific.candidate.category}_${mealSpecific.candidate.evidenceType}`,
            message_text: mealSpecific.todayFocusText,
            suggested_food_ids: mealSpecific.foodSuggestions.ids,
            is_scheduled: true,
            delivery_status: "pending",
            context: "today_focus",
          })
          .select("id")
          .single();

        // Same idempotency reasoning as the generic pipeline's own insert
        // below — a conflicting insert here means either the scheduled-
        // once-per-day guard or the shared-daily-claim guard already
        // caught an overlapping cron tick / concurrent Food Balance call;
        // skip appending anything rather than risk a duplicate.
        if (!insertError && inserted) return { line: mealSpecific.todayFocusText, recommendationId: inserted.id };
        if (insertError) return undefined;
      }
      // No meal-specific candidate cleared the evidence bar today — fall
      // through to the existing generic day-level pipeline below, exactly
      // as if the flag were off.
    }

    const candidates = generateRecommendationCandidates({
      meals,
      timezone: elig.timezone,
      todayLocalDate: localDate,
      dietaryProfile,
      profile,
      goal,
    });

    const ranked = rankRecommendationCandidates(candidates);
    const yesterdayLocalDate = recentLocalDates(localDate, 1)[0];
    const final = applyRepetitionAndFeedbackRules(ranked, history, yesterdayLocalDate);
    const top: TodaysFocusCandidate | undefined = final[0];
    if (!top) return undefined;

    // "Only when something meaningful needs attention" — skip entirely
    // (no row inserted, no line appended) rather than sending a neutral
    // reminder/positive message under this frequency setting.
    if (elig.todaysFocusFrequency === "meaningful_only" && (top.category === "insufficient_data" || top.category === "positive_reinforcement")) {
      return undefined;
    }

    // Reviewer-voice rewording of the template — decisions above stay
    // deterministic; only the phrasing is upgraded, and only for the
    // categories with a direct corpus analog. Falls back to the template
    // on any failure (see upgradeTodaysFocusCopy). Only applied to the
    // concise style: the explanatory style appends a hand-authored "why"
    // clause the rewording can't be allowed to restate or contradict.
    let message = renderTodayFocusMessage(top, elig.todaysFocusStyle);
    let messageVariant = top.messageVariant;
    if (elig.todaysFocusStyle !== "explanatory") {
      const reworded = await upgradeTodaysFocusCopy(db, top);
      if (reworded) {
        message = `*Today's focus:* ${reworded}`;
        // Suffix (rather than replace) so the review console can compare
        // template vs reviewer-voice delivery rates per variant.
        messageVariant = `${top.messageVariant}+rag`;
      }
    }

    const { data: inserted, error: insertError } = await db
      .from("todays_focus_recommendations")
      .insert({
        contact_id: elig.contactId,
        contact_type: elig.contactType,
        workspace_id: elig.workspaceId,
        local_date: localDate,
        timezone: elig.timezone,
        category: top.category,
        priority_score: top.tier * 100 + top.persistenceDays,
        confidence: top.confidence,
        analysis_window_days: TODAYS_FOCUS_ANALYSIS_WINDOW_DAYS,
        supporting_metrics: top.supportingMetrics,
        goal: goal ?? null,
        message_variant: messageVariant,
        message_text: message,
        suggested_food_ids: top.suggestedFoodIds,
        is_scheduled: true,
        delivery_status: "pending",
      })
      .select("id")
      .single();

    // Unique-violation on the scheduled-once-per-day partial index means
    // another overlapping cron tick already claimed today's slot for this
    // contact — same insert-then-send idempotency pattern as
    // meal_reminder_sends above. Skip appending anything this run.
    if (insertError || !inserted) return undefined;

    return { line: message, recommendationId: inserted.id };
  } catch (err) {
    console.error("[todays-focus] build failed:", elig.contactType, elig.contactId, err instanceof Error ? err.message : err);
    return undefined;
  }
}

async function markTodaysFocusDelivery(
  db: ReturnType<typeof createServiceClient>,
  recommendationId: string,
  status: "sent" | "failed"
): Promise<void> {
  await db.from("todays_focus_recommendations").update({ delivery_status: status }).eq("id", recommendationId);
}

// Cloudflare Pages has no built-in Cron Triggers (those are Workers-only) —
// this endpoint is meant to be pinged periodically (every ~15 min
// recommended) by an external scheduler or a small companion Worker, and is
// protected by a shared secret since it triggers real WhatsApp sends.
// Idempotency is enforced at the DB level (meal_reminder_sends' unique
// index), not just by the isReminderDue time-window check, so being pinged
// more often than necessary is safe — it just does less work, never sends
// duplicates.
interface ReminderTarget {
  id: string;
  contactType: "adults" | "gym";
  workspaceId: string;
  ownerId: string;
  fullName: string;
  whatsappNumber: string | null;
  timezone: string;
  remindersEnabled: boolean;
  reminderTimes: string[];
  /** adults-only — gym_clients has no relationship/age/gender fields, so
   * these stay undefined there and reminderDisplayName() falls back to
   * first name (the Uncle/Aunty convention doesn't apply to gym clients). */
  relationship?: string | null;
  age?: number | null;
  gender?: string | null;
  todaysFocusEnabled: boolean;
  todaysFocusFrequency: "daily" | "weekdays" | "meaningful_only";
  todaysFocusStyle: "concise" | "explanatory";
}

async function fetchTargets(db: ReturnType<typeof createServiceClient>): Promise<ReminderTarget[]> {
  const [{ data: adults }, { data: gym }] = await Promise.all([
    db
      .from("adults_contacts")
      .select(
        "id, workspace_id, caregiver_id, full_name, whatsapp_number, timezone, reminders_enabled, reminder_times, relationship, age, gender, todays_focus_enabled, todays_focus_frequency, todays_focus_style"
      )
      .eq("reminders_enabled", true)
      .is("deleted_at", null),
    db
      .from("gym_clients")
      .select(
        "id, workspace_id, trainer_id, full_name, whatsapp_number, timezone, reminders_enabled, reminder_times, todays_focus_enabled, todays_focus_frequency, todays_focus_style"
      )
      .eq("reminders_enabled", true)
      .is("deleted_at", null),
  ]);

  const map = (rows: any[] | null, contactType: "adults" | "gym"): ReminderTarget[] =>
    (rows ?? []).map((r) => ({
      id: r.id,
      contactType,
      workspaceId: r.workspace_id,
      ownerId: contactType === "adults" ? r.caregiver_id : r.trainer_id,
      fullName: r.full_name,
      whatsappNumber: r.whatsapp_number,
      timezone: r.timezone ?? "Asia/Kolkata",
      remindersEnabled: r.reminders_enabled,
      reminderTimes: Array.isArray(r.reminder_times) ? r.reminder_times : [],
      relationship: r.relationship,
      age: r.age,
      gender: r.gender,
      todaysFocusEnabled: r.todays_focus_enabled ?? true,
      todaysFocusFrequency: r.todays_focus_frequency ?? "daily",
      todaysFocusStyle: r.todays_focus_style ?? "concise",
    }));

  return [...map(adults, "adults"), ...map(gym, "gym")];
}

async function runMealReminders(db: ReturnType<typeof createServiceClient>) {
  const now = new Date();
  const targets = await fetchTargets(db);

  // One batched lookup for every distinct owner (caregiver/trainer) email
  // rather than a per-contact query — only needed for the
  // isTodaysFocusTestAccount allowlist check while the feature is behind a
  // flag; cheap regardless since this whole route already runs on a
  // service-role client.
  const ownerIds = [...new Set(targets.map((t) => t.ownerId).filter(Boolean))];
  const { data: ownerProfiles } = ownerIds.length
    ? await db.from("profiles").select("id, email").in("id", ownerIds)
    : { data: [] as { id: string; email: string }[] };
  const ownerEmailById = new Map((ownerProfiles ?? []).map((p: any) => [p.id, p.email as string]));

  let sent = 0;
  let skipped = 0;

  // Nutrition Guidance changes what a reminder says. With the flag off no
  // contact costs an extra query. With it on, the gate is per person
  // (before the clinical review only preview-whitelisted accounts' people
  // can be in Guidance), so loadWhatsAppGuidance decides for each one; a
  // reviewed policy, read once here, lets it skip the owner lookup.
  const guidanceRelease = GUIDANCE_ENABLED ? await loadReleaseState(db) : null;

  for (const target of targets) {
    if (!target.whatsappNumber) continue;

    for (const reminderTime of target.reminderTimes) {
      if (!isReminderDue(now, target.timezone, reminderTime)) continue;

      const { date: localDate } = getLocalDateAndTime(now, target.timezone);

      // Insert-then-send: if this fails (already logged, by another
      // overlapping run or a prior tick), skip sending entirely — this
      // ordering is what actually prevents a duplicate WhatsApp message,
      // not the isReminderDue time-window check above.
      const { error: logError } = await db.from("meal_reminder_sends").insert({
        contact_id: target.id,
        contact_type: target.contactType,
        local_date: localDate,
        reminder_time: reminderTime,
      });

      if (logError) {
        skipped++;
        continue;
      }

      // Guidance on: the reminder reports what's left, and Today's Focus,
      // which is coaching, isn't built at all. Never throws: a failure
      // falls back to the ordinary reminder.
      const guidance = guidanceRelease
        ? await loadWhatsAppGuidance(db, { contactId: target.id, contactType: target.contactType, now, release: guidanceRelease }).catch(
            (err) => {
              console.error("[reminders] guidance load failed:", target.contactType, target.id, err instanceof Error ? err.message : err);
              return null;
            }
          )
        : null;

      let todaysFocus: { line: string; recommendationId?: string } | undefined;
      if (!guidance && mealSlotForTime(reminderTime) === "breakfast") {
        todaysFocus = await buildTodaysFocusLine(
          db,
          {
            contactId: target.id,
            contactType: target.contactType === "adults" ? "adults_contact" : "gym_client",
            workspaceId: target.workspaceId,
            ownerEmail: ownerEmailById.get(target.ownerId) ?? null,
            timezone: target.timezone,
            todaysFocusEnabled: target.todaysFocusEnabled,
            todaysFocusFrequency: target.todaysFocusFrequency,
            todaysFocusStyle: target.todaysFocusStyle,
          },
          localDate
        );
      }

      try {
        const displayName = reminderDisplayName({
          fullName: target.fullName,
          relationship: target.relationship,
          age: target.age,
          gender: target.gender,
          normalizedWhatsappNumber: normalizePhone(target.whatsappNumber),
        });
        const guidanceReminder = guidance
          ? {
              balanceLine: formatBalanceLine(totalsToday(guidance)),
              freeForm: formatGuidanceReminder(displayName, mealSlotForTime(reminderTime), totalsToday(guidance)),
            }
          : undefined;
        await sendReminder(target.whatsappNumber, displayName, reminderTime, todaysFocus?.line, guidanceReminder);
        if (todaysFocus?.recommendationId) await markTodaysFocusDelivery(db, todaysFocus.recommendationId, "sent");
        sent++;
      } catch (err) {
        console.error("[reminders] send failed:", target.contactType, target.id, err instanceof Error ? err.message : err);
        if (todaysFocus?.recommendationId) await markTodaysFocusDelivery(db, todaysFocus.recommendationId, "failed");
      }
    }
  }

  return { checked: targets.length, sent, skipped };
}

// If a clarification question (e.g. "is this an omelette, a dosa, or a
// pancake?") goes unanswered for 10+ minutes, the meal previously just sat
// in whatsapp_conversations.pending_meal forever, never logged — and the
// conversation lock could get stuck at state: "processing" if a later
// message hit it (see conversation-handler.ts's saveBestGuessForClarification
// for the "a new photo arrives before the old question is answered" case,
// handled inline there since it has the full message-handling closures
// available). This handles the other case: nobody replied at all.
//
// Folded into this same route (rather than its own
// /api/cron/resolve-stale-clarifications file) purely for Worker bundle
// size — see this file's git history: a standalone route here previously
// pushed the Worker over Cloudflare Pages' 25 MiB bundle limit and failed
// a deploy. Both tasks are cron-triggered, share the same CRON_SECRET
// check, and are idempotent, so sharing one route/one ping is safe.
const STALE_CLARIFICATION_MS = 10 * 60 * 1000;

// A conversation must never come to REST in "processing" — that is the
// per-phone-number lock (conversation-handler's claimConversationLock),
// held only across an AI call.
//
// restingState() in the handler now prevents a reclaimed lock from being
// persisted, which was the cause of the one production incident: a user's
// conversation sat in "processing" and the meal branch — guarded by
// `state === "idle" || state === "awaiting_correction"` — silently
// declined to match her photos. She got nothing back for three days, and
// it surfaced only because she told someone.
//
// This sweep is the backstop. It does not care HOW a conversation got
// stranded: a crashed request between the claim and the release, a Worker
// eviction mid-analysis, or some future path that persists the lock again
// all look identical from here and all recover the same way. The failure
// is completely silent by nature — no error, no reply, nothing in
// meal_logs — so the only thing that catches it is looking.
//
// The threshold is deliberately far beyond the handler's own
// LOCK_STALE_MS (60s): a request legitimately mid-flight must never be
// swept out from under itself, and nothing is lost by waiting.
const STUCK_LOCK_MS = 10 * 60 * 1000;

async function runReleaseStuckLocks(db: ReturnType<typeof createServiceClient>) {
  const cutoff = new Date(Date.now() - STUCK_LOCK_MS).toISOString();

  const { data: stuck, error } = await db
    .from("whatsapp_conversations")
    .select("id, whatsapp_number, updated_at")
    .eq("state", "processing")
    .lt("updated_at", cutoff);

  if (error) {
    console.error("[release-stuck-locks] lookup failed:", error.message);
    return { released: 0 };
  }
  if (!stuck || stuck.length === 0) return { released: 0 };

  let released = 0;
  for (const conv of stuck) {
    // pending_meal is deliberately left alone. The idle path ignores it
    // unless it is a save from the last hour (RECENT_SAVE_WINDOW_MS), in
    // which case it is exactly what "undo" needs — so clearing it here
    // would silently remove that option from someone whose meal did save
    // before the request died.
    const { error: updateError } = await db
      .from("whatsapp_conversations")
      .update({ state: "idle", updated_at: new Date().toISOString() })
      .eq("id", conv.id)
      .eq("state", "processing");

    if (updateError) {
      console.error("[release-stuck-locks] release failed:", conv.id, updateError.message);
      continue;
    }
    // Loud on purpose. Every occurrence is a user who was getting silence,
    // and the count alone in the cron response is easy to never look at.
    console.warn(
      "[release-stuck-locks] released a conversation stuck since",
      conv.updated_at,
      "— messages were being silently ignored until now"
    );
    released++;
  }

  return { released };
}

async function runResolveStaleClarifications(db: ReturnType<typeof createServiceClient>) {
  const cutoff = new Date(Date.now() - STALE_CLARIFICATION_MS).toISOString();

  const { data: stale } = await db
    .from("whatsapp_conversations")
    .select("*")
    .eq("state", "awaiting_clarification")
    .lt("last_message_at", cutoff);

  let resolved = 0;
  let skipped = 0;

  for (const conv of stale ?? []) {
    const pending = conv.pending_meal;
    if (!pending) {
      skipped++;
      continue;
    }

    // A pending meal the analyzer never managed to read any food out of is
    // dropped rather than force-saved — see analysisHasFoodContent. This
    // sweep commits pending_meal to meal_logs unreviewed, so without the
    // guard a failed analysis became a junk meal row plus a WhatsApp
    // message quoting the model's error text back as the meal's contents.
    if (!analysisHasFoodContent(pending)) {
      await db
        .from("whatsapp_conversations")
        .update({ state: "idle", pending_meal: null, updated_at: new Date().toISOString() })
        .eq("id", conv.id);
      skipped++;
      continue;
    }

    const isAdults = !!conv.adults_contact_id;
    const entityId = isAdults ? conv.adults_contact_id : conv.client_id;

    // Loads the caregiver alongside the timezone in one round trip. The
    // caregiver_id matters twice below: it is the meal's trainer_id, and it
    // is who the push notification goes to.
    let timezone: string | undefined;
    let adultsContact: FamilyMealContact | null = null;
    let trainerId: string | null = null;
    if (isAdults) {
      const { data: contact } = await db
        .from("adults_contacts")
        .select("id, full_name, caregiver_id, relationship, relationship_type, gender, timezone")
        .eq("id", entityId)
        .maybeSingle();
      timezone = contact?.timezone;
      adultsContact = (contact as (FamilyMealContact & { timezone?: string }) | null) ?? null;
      trainerId = adultsContact?.caregiver_id ?? null;
    } else {
      const { data: client } = await db
        .from("gym_clients")
        .select("trainer_id")
        .eq("id", entityId)
        .maybeSingle();
      trainerId = client?.trainer_id ?? null;
    }

    const resolvedLabel = resolveStaleMealLabel(pending.meal_type, new Date(), timezone);

    const estimate = {
      meal_type: resolvedLabel,
      foods: pending.foods,
      total_calories_min: pending.total_calories_min,
      total_calories_max: pending.total_calories_max,
      total_protein_min: pending.total_protein_min,
      total_protein_max: pending.total_protein_max,
      total_carbs_min: pending.total_carbs_min,
      total_carbs_max: pending.total_carbs_max,
      total_fat_min: pending.total_fat_min,
      total_fat_max: pending.total_fat_max,
      total_fiber_min: pending.total_fiber_min,
      total_fiber_max: pending.total_fiber_max,
      ai_summary: pending.summary,
    };

    // A correction to an already-saved meal that paused on a question
    // carries that meal's id (see savedMealIdOf in conversation-handler):
    // its best guess replaces the saved row. Inserting it made a second
    // meal next to the stale original. If that row is gone (deleted since),
    // the meal is saved as a new one, as before.
    let mealRow: { id: string } | null = null;
    let updatedExisting = false;
    if (typeof pending.savedMealId === "string") {
      const { data: updated, error: updateError } = await db
        .from("meal_logs")
        .update(estimate)
        .eq("id", pending.savedMealId)
        .select("id")
        .maybeSingle();
      if (updateError) {
        console.error("[resolve-stale-clarifications] meal_logs update failed:", conv.id, updateError.message);
        skipped++;
        continue;
      }
      mealRow = updated ?? null;
      updatedExisting = !!mealRow;
    }

    if (!mealRow) {
      const { data: inserted, error: mealError } = await db
        .from("meal_logs")
        .insert({
          ...(isAdults ? { adults_contact_id: entityId } : { client_id: entityId }),
          workspace_id: conv.workspace_id,
          // whatsapp_conversations has NO trainer_id column, so the old
          // `conv.trainer_id` here was always undefined and every meal this
          // sweep committed landed with a null trainer_id. It comes from the
          // contact/client, exactly as conversation-handler resolves it.
          trainer_id: trainerId,
          logged_at: new Date().toISOString(),
          ...estimate,
          image_url: pending.image_url ?? null,
          source: "whatsapp",
        })
        .select("id")
        .single();

      if (mealError || !inserted) {
        console.error("[resolve-stale-clarifications] meal_logs insert failed:", conv.id, mealError?.message);
        skipped++;
        continue;
      }
      mealRow = inserted;
    }

    // Vitamins and minerals, behind GUIDANCE_MICRONUTRIENTS_ENABLED (a no-op
    // when off). Never throws.
    await afterMealSaved(db, {
      mealLogId: mealRow.id,
      isAdults,
      entityId,
      analysis: pending,
      trigger: updatedExisting ? "correction" : "ingestion",
    });
    // Food Quality, for someone who has it on. Never throws.
    await classifySavedMeal(db, {
      mealId: mealRow.id,
      isAdults,
      entityId,
      analysis: pending,
      message: pending.said_cues,
      trigger: updatedExisting ? "correction" : "ingestion",
    });

    try {
      if (conv.whatsapp_number) {
        await sendTextMessage(
          conv.whatsapp_number,
          `Since I didn't hear back, I've ${updatedExisting ? "updated" : "saved"} your ${formatStaleMealLabel(resolvedLabel).toLowerCase()} using my best guess: ${pending.summary}.`
        );
      }
    } catch (err) {
      console.error("[resolve-stale-clarifications] notification send failed:", conv.id, err instanceof Error ? err.message : err);
    }

    // The caregiver's push. Easy to miss that it belongs here: this sweep
    // saves a meal and messages the person who ATE it, which reads like the
    // notifying is done — but the family-plan caregiver watching from the
    // app got nothing, so every meal whose clarification went unanswered
    // was invisible to them while still appearing in the app. Same
    // best-effort contract as the WhatsApp path: never throws. Not sent
    // again for an update: the caregiver heard about this meal when it was
    // first saved, as with any other correction.
    if (isAdults && adultsContact && !updatedExisting) {
      await notifyCaregiverOfFamilyMeal(db, {
        workspaceId: conv.workspace_id,
        mealType: resolvedLabel,
        analysis: pending,
        contact: adultsContact,
      });
    }

    await db
      .from("whatsapp_conversations")
      .update({
        state: "idle",
        pending_meal: { ...pending, status: "saved", savedMealId: mealRow.id, updatedAt: new Date().toISOString() },
        updated_at: new Date().toISOString(),
      })
      .eq("id", conv.id);

    resolved++;
  }

  return { checked: (stale ?? []).length, resolved, skipped };
}

// Weekly WhatsApp share-card mention (see this feature's spec: "You
// earned a share card this week: ..."). Folded into this same cron route
// rather than a new one — same Worker bundle-size reasoning as
// runResolveStaleClarifications above, and this route is already pinged
// periodically and already loops every contact/client. Gated to at most
// once every 6 days per contact via last_weekly_wins_sent_at (migration
// 0033) so a route pinged every ~15 min doesn't resend constantly.
//
// Deliberately does NOT compute the full Food Balance Score here (that
// would require importing @nutriai/health-scoring's calculateFoodBalanceScore,
// meaningfully growing this route's bundle) — only picks from the
// meal-count-based concepts (streaks, comeback, etc.), same trade-off as
// src/lib/share-cards/weekly-summary.ts documents. TODO: once this cron
// (or a real weekly-digest job) already computes the Food Balance Score
// for another reason, wire componentScores through so balanced/protein/
// fiber-all-week and the improvement cards can be featured here too.
const WEEKLY_WINS_MIN_GAP_MS = 6 * 24 * 60 * 60 * 1000;

interface WeeklyWinsTarget {
  id: string;
  contactType: "adults" | "gym";
  whatsappNumber: string | null;
  lastWeeklyWinsSentAt: string | null;
}

async function fetchWeeklyWinsTargets(db: ReturnType<typeof createServiceClient>): Promise<WeeklyWinsTarget[]> {
  const [{ data: adults }, { data: gym }] = await Promise.all([
    db.from("adults_contacts").select("id, whatsapp_number, last_weekly_wins_sent_at").is("deleted_at", null),
    db.from("gym_clients").select("id, whatsapp_number, last_weekly_wins_sent_at").is("deleted_at", null),
  ]);

  const map = (rows: any[] | null, contactType: "adults" | "gym"): WeeklyWinsTarget[] =>
    (rows ?? []).map((r) => ({
      id: r.id,
      contactType,
      whatsappNumber: r.whatsapp_number,
      lastWeeklyWinsSentAt: r.last_weekly_wins_sent_at,
    }));

  return [...map(adults, "adults"), ...map(gym, "gym")];
}

/** Paused by product decision (Aug 15, 2026): the weekly "🎉 You earned a
 * share card" WhatsApp message is not being sent for now. Kill-switch
 * rather than deletion so the picker/copy/tests stay intact and turning it
 * back on is a one-line change. Share cards themselves still generate and
 * remain visible on /my-progress — only the proactive WhatsApp mention is
 * off. */
const WEEKLY_WINS_WHATSAPP_ENABLED = false;

async function runWeeklyWinsShareCards(db: ReturnType<typeof createServiceClient>) {
  if (!WEEKLY_WINS_WHATSAPP_ENABLED) return;
  const now = new Date();
  const targets = await fetchWeeklyWinsTargets(db);

  let sent = 0;
  let skipped = 0;

  for (const target of targets) {
    if (!target.whatsappNumber) continue;
    if (target.lastWeeklyWinsSentAt && now.getTime() - new Date(target.lastWeeklyWinsSentAt).getTime() < WEEKLY_WINS_MIN_GAP_MS) {
      continue;
    }

    try {
      const fourteenDaysAgo = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000);
      const { data: meals } = await db
        .from("meal_logs")
        .select("logged_at, meal_type, total_protein_min, total_protein_max, total_fiber_min, total_fiber_max")
        .eq(target.contactType === "adults" ? "adults_contact_id" : "client_id", target.id)
        .gte("logged_at", fourteenDaysAgo.toISOString());

      const mealInputs: ShareCardMealInput[] = (meals ?? []).map((m: any) => ({
        loggedAt: m.logged_at,
        mealType: m.meal_type,
        totalProteinMin: m.total_protein_min ?? 0,
        totalProteinMax: m.total_protein_max ?? 0,
        totalFiberMin: m.total_fiber_min ?? 0,
        totalFiberMax: m.total_fiber_max ?? 0,
      }));
      const distinctLoggingDaysThisWeek = new Set(
        mealInputs
          .filter((m) => (now.getTime() - new Date(m.loggedAt).getTime()) / 86400000 <= 7)
          .map((m) => m.loggedAt.slice(0, 10))
      ).size;

      const card = pickWeeklyWhatsAppWin(mealInputs, distinctLoggingDaysThisWeek, now);
      if (!card) {
        skipped++;
        continue;
      }

      const domain = getProductDomain(target.contactType === "adults" ? "adults" : "gym");
      await sendTextMessage(target.whatsappNumber, buildWeeklyWinsWhatsAppLine(card, `https://${domain}/my-progress`));

      await db
        .from(target.contactType === "adults" ? "adults_contacts" : "gym_clients")
        .update({ last_weekly_wins_sent_at: now.toISOString() })
        .eq("id", target.id);
      sent++;
    } catch (err) {
      console.error("[weekly-wins] send failed:", target.contactType, target.id, err instanceof Error ? err.message : err);
      skipped++;
    }
  }

  return { checked: targets.length, sent, skipped };
}

// Emails the workspace owner ~3 days before a card-backed trial ends (see
// src/lib/entitlements/entitlements.ts's requiresCardBeforeFirstTrial /
// applyProviderSubscriptionSnapshot for how a real trial_end_at gets set).
// Folded into this same route rather than its own file — same Worker
// bundle-size reasoning as runResolveStaleClarifications/runWeeklyWinsShareCards
// above; a standalone /api/cron/send-trial-reminders route added ~900 KiB of
// its own framework overhead on top of send-meal-reminders' existing ~600
// KiB, which helped push the whole deployment's aggregate Pages Functions
// size over the 25 MiB limit and failed two deploys. Only ever targets
// entitlements that went through the "add card before first trial" checkout
// flow (payment_provider "stripe" + a real provider_subscription_id on
// file) — the legacy card-free trial (startTrialIfNeeded with no checkout)
// also sets trial_end_at, but nothing would actually be charged there, so
// "your card will be charged automatically" would be actively wrong to send
// those users.
const TRIAL_REMINDER_WINDOW_DAYS = 3;

interface TrialReminderCandidate {
  workspaceId: string;
  module: "adults" | "gym";
  ownerId: string;
  trialEndAt: string;
}

async function fetchTrialReminderCandidates(db: ReturnType<typeof createServiceClient>): Promise<TrialReminderCandidate[]> {
  const now = new Date();
  const windowStart = now.toISOString();
  const windowEnd = new Date(now.getTime() + TRIAL_REMINDER_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString();

  const { data } = await db
    .from("entitlements")
    .select("workspace_id, module, owner_id, trial_end_at")
    .eq("status", "trialing")
    .eq("payment_provider", "stripe")
    .not("provider_subscription_id", "is", null)
    .is("trial_reminder_sent_at", null)
    .gte("trial_end_at", windowStart)
    .lte("trial_end_at", windowEnd);

  return (data ?? []).map((row: any) => ({
    workspaceId: row.workspace_id,
    module: row.module,
    ownerId: row.owner_id,
    trialEndAt: row.trial_end_at,
  }));
}

async function runTrialReminders(db: ReturnType<typeof createServiceClient>) {
  const candidates = await fetchTrialReminderCandidates(db);
  let sent = 0;
  let skipped = 0;

  for (const candidate of candidates) {
    const { data: profile } = await db
      .from("profiles")
      .select("full_name, email")
      .eq("id", candidate.ownerId)
      .maybeSingle();

    if (!profile?.email) {
      skipped++;
      continue;
    }

    try {
      // Deliberately not a live Stripe billing-portal URL — generating one
      // needs stripeProvider.openBillingPortal(), which would pull the
      // Stripe SDK into this already-shared route's bundle. /billing is a
      // stable, always-valid destination regardless.
      const billingPortalUrl = `https://tistrahealth.com/billing?module=${candidate.module}`;

      const result = await sendTrialReminderEmail({
        to: profile.email,
        ownerName: profile.full_name ?? undefined,
        module: candidate.module,
        trialEndAt: new Date(candidate.trialEndAt),
        billingPortalUrl,
      });

      if (!result.ok) {
        skipped++;
        continue;
      }

      await db
        .from("entitlements")
        .update({ trial_reminder_sent_at: new Date().toISOString() })
        .eq("workspace_id", candidate.workspaceId)
        .eq("module", candidate.module);
      sent++;
    } catch (err) {
      console.error("[trial-reminders] send failed:", candidate.workspaceId, candidate.module, err instanceof Error ? err.message : err);
      skipped++;
    }
  }

  return { checked: candidates.length, sent, skipped };
}

export async function POST(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  const authHeader = request.headers.get("authorization");
  if (!secret || authHeader !== `Bearer ${secret}`) {
    return new NextResponse("Unauthorized", { status: 401 });
  }

  const db = createServiceClient();
  // pushTokens runs last, not in the Promise.all: it resolves receipts for
  // messages sent at least 5 minutes ago, so letting this run's own sends
  // land first costs nothing and occasionally resolves them a cycle sooner.
  const [reminders, staleClarifications, weeklyWins, trialReminders] = await Promise.all([
    runMealReminders(db),
    runResolveStaleClarifications(db),
    runWeeklyWinsShareCards(db),
    runTrialReminders(db),
  ]);
  const pushTokens = await pruneDeadPushTokens();
  // After the tasks above, so a lock one of them is holding is never a
  // candidate — and before the response, so the count is reported.
  const stuckLocks = await runReleaseStuckLocks(db);

  return NextResponse.json({ reminders, staleClarifications, weeklyWins, trialReminders, pushTokens, stuckLocks });
}
