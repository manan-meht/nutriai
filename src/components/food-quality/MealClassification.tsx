"use client";

import { useId, useState } from "react";

import {
  CATEGORY_LABELS,
  DISCRETIONARY_TYPES,
  type ClassificationSource,
  type DiscretionaryType,
  type FoodQualityCategory,
  type FoodQualityComponent,
  type FoodQualityConfidence,
  type FoodQualityMealDetail,
} from "@nutriai/dashboard-core";

import { MealPhoto } from "@/components/guidance/MealPhoto";
import { clockTime, mealLabel, primaryAction, quietButton, timeIn } from "@/components/guidance/ui";

import { chip, ErrorText, field, kcal, secondaryButton, useFoodQualityAction, type FoodQualityTarget } from "./parts";

// One meal's classification: what counted, why, how sure it is, and the way
// to put it right.

const CONFIDENCE: Record<FoodQualityConfidence, string> = { HIGH: "High confidence", MEDIUM: "Medium confidence", LOW: "Low confidence" };
const SOURCE: Partial<Record<ClassificationSource, string>> = {
  USER_CONFIRMED: "Confirmed",
  USER_CORRECTED: "Corrected",
  COACH_CORRECTED: "Corrected by coach",
  SAVED_RULE: "Saved food",
};
const CHOICES: Array<Exclude<FoodQualityCategory, "UNKNOWN">> = ["WHOLE_FOOD", "TRADITIONAL_PREPARATION", "FUNCTIONAL_PROCESSED", "DISCRETIONARY", "MIXED"];

export interface MealContext {
  target: FoodQualityTarget;
  timezone: string;
  canCorrect: boolean;
  canReview: boolean;
  /** Who a saved food would apply to: "you", or a first name. */
  savedFor: string;
  /** After a change, for data held outside the page's own. */
  onChanged?: () => void;
}

export function QuestionCard({ meal, context }: { meal: FoodQualityMealDetail; context: MealContext }) {
  const { run, pending, error } = useFoodQualityAction(context.target, context.onChanged);
  if (!meal.question) return null;
  const answer = (optionId: string) => run("fq-answer", { mealId: meal.mealId, optionId });
  return (
    <div className="rounded-xl border border-[var(--gm-border)] bg-[var(--gm-raised)] p-4">
      <div className="flex gap-3">
        <MealPhoto url={meal.photoUrl} label={meal.title} />
        <div className="min-w-0">
          <p className="font-medium text-[var(--gm-text)]">{meal.question.text}</p>
          <p className="mt-1 text-sm text-[var(--gm-text-secondary)]">
            {meal.title} · {when(meal, context.timezone)}
          </p>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label={meal.question.text}>
        {meal.question.options.map((o) => (
          <button key={o.id} type="button" disabled={pending} onClick={() => answer(o.id)} className={chip(false)}>
            {o.label}
          </button>
        ))}
      </div>
      <div className="mt-2 empty:hidden">
        <ErrorText>{error}</ErrorText>
      </div>
    </div>
  );
}

const when = (meal: FoodQualityMealDetail, timezone: string) =>
  `${timeIn(meal.loggedAt, timezone, { weekday: "short", day: "numeric", month: "short" })}, ${clockTime(meal.loggedAt, timezone)}`;

function CorrectionForm({ meal, food, context, onClose }: { meal: FoodQualityMealDetail; food: FoodQualityComponent; context: MealContext; onClose: () => void }) {
  const { run, pending, error } = useFoodQualityAction(context.target, context.onChanged);
  const id = useId();
  const [category, setCategory] = useState<FoodQualityCategory | "">(food.category === "UNKNOWN" ? "" : food.category);
  const [type, setType] = useState<DiscretionaryType>(food.discretionaryType ?? "other");
  const [share, setShare] = useState(String(food.category === "MIXED" && food.calories > 0 ? Math.round((food.discretionaryCalories / food.calories) * 100) : 50));
  const [reason, setReason] = useState("");
  const [remember, setRemember] = useState(false);
  const counts = category === "DISCRETIONARY" || category === "MIXED";

  return (
    <form
      className="mt-3 space-y-3 rounded-xl border border-[var(--gm-border-strong)] p-4"
      onSubmit={(e) => {
        e.preventDefault();
        run(
          "fq-correct",
          {
            mealId: meal.mealId,
            componentKey: food.key,
            category,
            discretionaryType: counts ? type : null,
            discretionaryShare: category === "MIXED" ? Number(share) / 100 : null,
            reason: reason.trim() || null,
            applyToFuture: remember,
          },
          onClose
        );
      }}
    >
      <div>
        <label htmlFor={`${id}-category`} className="mb-1 block text-xs text-[var(--gm-text-secondary)]">
          {food.name} is
        </label>
        <select id={`${id}-category`} required value={category} onChange={(e) => setCategory(e.target.value as FoodQualityCategory)} className={field}>
          <option value="" disabled>
            Choose one
          </option>
          {CHOICES.map((c) => (
            <option key={c} value={c}>
              {CATEGORY_LABELS[c]}
            </option>
          ))}
        </select>
      </div>
      {counts && (
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor={`${id}-type`} className="mb-1 block text-xs text-[var(--gm-text-secondary)]">
              Kind of food
            </label>
            <select id={`${id}-type`} value={type} onChange={(e) => setType(e.target.value as DiscretionaryType)} className={field}>
              {DISCRETIONARY_TYPES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>
          {category === "MIXED" && (
            <div>
              <label htmlFor={`${id}-share`} className="mb-1 block text-xs text-[var(--gm-text-secondary)]">
                How much of it is discretionary (%)
              </label>
              <input id={`${id}-share`} type="number" inputMode="numeric" min={1} max={99} required value={share} onChange={(e) => setShare(e.target.value)} className={`${field} tabular-nums`} />
            </div>
          )}
        </div>
      )}
      <div>
        <label htmlFor={`${id}-reason`} className="mb-1 block text-xs text-[var(--gm-text-secondary)]">
          Why (optional)
        </label>
        <input id={`${id}-reason`} type="text" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Made at home with less sugar" className={field} />
      </div>
      <label className="flex items-start gap-3 text-sm text-[var(--gm-text)]">
        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[var(--gm-accent)]" />
        <span>
          Use this whenever {context.savedFor === "you" ? "I log" : `${context.savedFor} logs`} {food.name}
          <span className="block text-[var(--gm-text-secondary)]">It applies to {context.savedFor === "you" ? "your meals" : `${context.savedFor}'s meals`} only.</span>
        </span>
      </label>
      <ErrorText>{error}</ErrorText>
      <div className="flex gap-3">
        <button type="submit" disabled={pending} className={primaryAction}>
          {pending ? "Saving…" : "Save"}
        </button>
        <button type="button" disabled={pending} onClick={onClose} className={secondaryButton}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function MealClassification({ meal, context }: { meal: FoodQualityMealDetail; context: MealContext }) {
  const [editing, setEditing] = useState<string | null>(null);
  const { run, pending, error } = useFoodQualityAction(context.target, context.onChanged);

  return (
    <article className="rounded-xl bg-[var(--gm-raised)] p-4">
      <div className="flex gap-3">
        <MealPhoto url={meal.photoUrl} label={meal.title} />
        <div className="min-w-0 flex-1">
          <h4 className="font-medium text-[var(--gm-text)]">{meal.title}</h4>
          <p className="mt-0.5 text-sm text-[var(--gm-text-secondary)]">
            {mealLabel(meal.mealType)} · {when(meal, context.timezone)}
          </p>
          <p className="mt-1.5 text-sm tabular-nums text-[var(--gm-text)]">
            {kcal(meal.discretionaryKcal)} discretionary of {kcal(meal.totalKcal)}
          </p>
        </div>
      </div>
      {meal.pending ? (
        <p className="mt-3 text-sm text-[var(--gm-text-secondary)]">This meal hasn&apos;t been classified yet.</p>
      ) : (
        <>
          <p className="mt-3 text-sm text-[var(--gm-text-secondary)]">
            {meal.reason} <span className="text-[var(--gm-text-muted)]">{CONFIDENCE[meal.confidence]}.</span>
          </p>
          <ul className="mt-3 divide-y divide-[var(--gm-border)] border-t border-[var(--gm-border)]">
            {meal.components.map((c) => (
              <li key={c.key} className="py-3 last:pb-0">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-sm font-medium text-[var(--gm-text)]">
                    {c.name}
                    {c.partOf && <span className="font-normal text-[var(--gm-text-muted)]"> in {c.partOf}</span>}
                  </span>
                  <span className="shrink-0 text-sm tabular-nums text-[var(--gm-text-secondary)]">{kcal(c.calories)}</span>
                </div>
                <p className="mt-0.5 text-sm text-[var(--gm-text-secondary)]">
                  {CATEGORY_LABELS[c.category]}
                  {c.category === "MIXED" && `, ${kcal(c.discretionaryCalories)} of it`}
                  {c.unknownCalories > 0 && c.category !== "UNKNOWN" && `, ${kcal(c.unknownCalories)} not settled`}
                  {SOURCE[c.source] && ` · ${SOURCE[c.source]}`}
                </p>
                {c.reason && <p className="mt-0.5 text-xs text-[var(--gm-text-muted)]">{c.reason}</p>}
                {context.canCorrect &&
                  (editing === c.key ? (
                    <CorrectionForm meal={meal} food={c} context={context} onClose={() => setEditing(null)} />
                  ) : (
                    <button type="button" onClick={() => setEditing(c.key)} className={`${quietButton} mt-1`}>
                      Edit<span className="sr-only"> the classification of {c.name}</span>
                    </button>
                  ))}
              </li>
            ))}
          </ul>
        </>
      )}
      {meal.question && context.canCorrect && (
        <div className="mt-3">
          <QuestionCard meal={{ ...meal, photoUrl: null }} context={context} />
        </div>
      )}
      {context.canReview && meal.reviewStatus === "unreviewed" && (
        <button type="button" disabled={pending} onClick={() => run("fq-reviewed", { mealId: meal.mealId })} className={`${secondaryButton} mt-3`}>
          Looks right
        </button>
      )}
      <ErrorText>{error}</ErrorText>
    </article>
  );
}
