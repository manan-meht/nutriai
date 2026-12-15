"use client";

import { useState } from "react";

import type { GuidanceActions } from "@/lib/guidance/bound-actions";
import type { NextMealView } from "@/lib/guidance/next-steps";
import type { MealSuggestion } from "@/lib/guidance/suggestions";

import { useGuidanceAction } from "./use-guidance-action";
import { estimate, fmt, primaryAction, quietButton } from "./ui";

// The inside of the next-meal card: a plan if one's made, otherwise the
// suggestion with "Plan this meal" and "Show another option". Planning
// never counts as eating; "I had this" logs the planned portions as a meal,
// once, and a photo of the meal does the same job.


function SuggestionBody({ suggestion }: { suggestion: MealSuggestion }) {
  const e = suggestion.estimate;
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <h3 className="text-lg font-bold sm:text-2xl">{suggestion.title}</h3>
        <ul className="mt-1 space-y-0.5 text-[var(--gm-text)] sm:text-lg">
          {suggestion.components.map((c) => (
            <li key={c.id}>{c.portion}</li>
          ))}
        </ul>
        <p className="mt-2 text-sm text-[var(--gm-text-secondary)]">
          About{" "}
          {[
            e.protein != null && `${fmt(e.protein)} g protein`,
            e.calories != null && `${estimate(e.calories, "calories")} kcal`,
            e.fiber != null && `${fmt(e.fiber)} g fibre`,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
        {suggestion.brings && (
          <p className="mt-1 text-sm font-medium text-[var(--gm-accent-text)]">
            Also a source of {suggestion.brings.label.toLowerCase()}: about {fmt(suggestion.brings.amount)} {suggestion.brings.unit}.
          </p>
        )}
        <p className="mt-1 text-sm italic text-[var(--gm-text-muted)]">
          Portions are a guide, sized to what&apos;s left today. Estimates from{" "}
          {[...new Set(suggestion.components.map((c) => c.source.dataset))].join(", ")}.
        </p>
      </div>
    </div>
  );
}

export function GuidanceNextMeal({ nextMeal, actions }: { nextMeal: NextMealView; actions?: GuidanceActions }) {
  const [index, setIndex] = useState(0);
  const [changing, setChanging] = useState(false);
  const { run, pending, error } = useGuidanceAction();
  const result = nextMeal.suggestions;
  const plan = nextMeal.plan;

  const notes = result.notes.length > 0 && (
    <ul className="mt-3 space-y-1 text-xs text-[var(--gm-text-secondary)]">
      {result.notes.map((n) => (
        <li key={n}>{n}</li>
      ))}
    </ul>
  );
  const errorLine = error && (
    <p role="alert" className="mt-3 text-sm font-medium text-[var(--gm-error-text)]">
      {error}
    </p>
  );

  if (plan && !changing) {
    return (
      <div className="mt-5">
        <p className="mb-2 inline-flex rounded-full bg-[var(--gm-accent-soft)] px-2.5 py-0.5 text-xs font-semibold text-[var(--gm-accent-text)]">
          {plan.logged ? "Planned · logged" : "Planned"}
        </p>
        <SuggestionBody suggestion={plan.suggestion} />
        {plan.logged ? (
          <p className="mt-4 border-t border-[var(--gm-border)] pt-3 text-sm text-[var(--gm-text-secondary)]">
            This meal is logged. The logged meal is what counts; the plan isn&apos;t added again.
          </p>
        ) : (
          actions && (
            <>
              <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-3">
                {!nextMeal.isTomorrow && (
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => run(() => actions.confirmPlannedMeal(plan.id))}
                    className={primaryAction}
                  >
                    I had this
                  </button>
                )}
                <button type="button" disabled={pending} onClick={() => setChanging(true)} className={quietButton}>
                  Change
                </button>
                <button type="button" disabled={pending} onClick={() => run(() => actions.cancelPlan(plan.id))} className={quietButton}>
                  Remove plan
                </button>
              </div>
              <p className="mt-4 border-t border-[var(--gm-border)] pt-3 text-sm text-[var(--gm-text-secondary)]">
                A plan isn&apos;t counted. &ldquo;I had this&rdquo; logs these portions, or send a photo of what you eat.
              </p>
            </>
          )
        )}
        {errorLine}
      </div>
    );
  }

  if (result.kind === "fallback") {
    return (
      <div className="mt-5">
        <p className="text-[var(--gm-text-secondary)]">{result.message}</p>
        {notes}
      </div>
    );
  }

  const options = result.options;
  const current = options[index % options.length];
  return (
    <div className="mt-5">
      <SuggestionBody suggestion={current} />
      {actions && (
        <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-3">
          <button
            type="button"
            disabled={pending}
            onClick={() => run(() => actions.planMeal(current.id), () => setChanging(false))}
            className={primaryAction}
          >
            {plan ? "Plan this instead" : "Plan this meal"}
          </button>
          {options.length > 1 && (
            <button type="button" disabled={pending} onClick={() => setIndex((i) => i + 1)} className={quietButton}>
              Show another option
            </button>
          )}
          {plan && (
            <button type="button" onClick={() => setChanging(false)} className={quietButton}>
              Keep the plan
            </button>
          )}
        </div>
      )}
      {errorLine}
      {notes}
      <p className="mt-5 border-t border-[var(--gm-border)] pt-3 text-sm text-[var(--gm-text-secondary)]">
        Plan first. Confirm what you eat later.
      </p>
    </div>
  );
}
