"use client";

import { useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";

import { STATUS_LABELS, formatPercentage, statusTone, targetBar, type FoodQualityActionResult, type FoodQualityPeriod, type FoodQualityStatus } from "@nutriai/dashboard-core";

import { foodQualityAction } from "@/app/actions/food-quality";
import type { GuidanceSurface } from "@/lib/guidance/request-actor";

// Shared pieces of the Food Quality screens. Colours are the --gm-* tokens:
// .guidance-theme sets them in Guidance, .tracking-tokens on the Tracking
// dashboards, so each screen is written once.

export const field =
  "w-full rounded-xl border border-[var(--gm-border-strong)] bg-[var(--gm-raised)] px-3 py-2.5 text-sm text-[var(--gm-text)] outline-none focus:border-[var(--gm-accent)] focus:ring-2 focus:ring-[var(--gm-accent-soft)] transition";
export const secondaryButton =
  "inline-flex items-center justify-center rounded-xl border border-[var(--gm-border-strong)] px-4 py-2.5 text-sm font-medium text-[var(--gm-text)] hover:bg-[var(--gm-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--gm-accent)] disabled:opacity-60 transition";
export const chip = (selected: boolean) =>
  `rounded-full border px-3.5 py-2 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--gm-accent)] disabled:opacity-60 transition ${
    selected
      ? "border-[var(--gm-accent)] bg-[var(--gm-accent-soft)] text-[var(--gm-accent-text)]"
      : "border-[var(--gm-border-strong)] text-[var(--gm-text-secondary)] hover:text-[var(--gm-text)]"
  }`;

export const kcal = (n: number) => `${Math.round(n).toLocaleString("en-US")} kcal`;

/** Who is being looked at, and where the calls go. */
export interface FoodQualityTarget {
  surface: GuidanceSurface;
  contactId: string;
}

const FAILED = "That didn't work. Please try again.";

/** Sends one change and refreshes the page's data, so every card agrees. */
export function useFoodQualityAction({ surface, contactId }: FoodQualityTarget, onChanged?: () => void) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function run(op: string, input: object, onDone?: () => void) {
    setError(null);
    startTransition(async () => {
      try {
        const result: FoodQualityActionResult = await foodQualityAction(surface, contactId, op, input);
        if (!result.ok) return setError(result.message || FAILED);
        onDone?.();
        onChanged?.();
        router.refresh();
      } catch {
        setError(FAILED);
      }
    });
  }
  return { run, pending, error };
}

export function ErrorText({ children }: { children: ReactNode }) {
  if (!children) return null;
  return (
    <p role="alert" className="text-sm text-[var(--gm-error-text)]">
      {children}
    </p>
  );
}

/** The status in words. The dot repeats it and never carries it alone. */
export function StatusPill({ status }: { status: FoodQualityStatus }) {
  const dot = { good: "bg-[var(--gm-accent)]", attention: "bg-[var(--gm-over)]", neutral: "bg-[var(--gm-text-muted)]" }[statusTone(status)];
  return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap rounded-full border border-[var(--gm-border-strong)] px-3 py-1 text-sm font-medium text-[var(--gm-text)]">
      <span className={`h-2 w-2 rounded-full ${dot}`} aria-hidden="true" />
      {STATUS_LABELS[status]}
    </span>
  );
}

export function TargetBar({ period }: { period: FoodQualityPeriod }) {
  const bar = targetBar(period);
  const label =
    period.percentage == null
      ? "No meals to show yet"
      : `${formatPercentage(period.percentage)} discretionary calories${period.targetPercentage == null ? "" : `, target under ${formatPercentage(period.targetPercentage)}`}. The bar runs from 0% to ${bar.scale}%.`;
  // The target's label is centred on its marker, and kept inside the card.
  const at = bar.target ?? 0;
  return (
    <div role="img" aria-label={label}>
      <div className="relative py-1">
        <div className="flex h-3 gap-0.5 overflow-hidden rounded-full bg-[var(--gm-track)]">
          {bar.within > 0 && <span className="bg-[var(--gm-accent)]" style={{ width: `${bar.within}%` }} />}
          {bar.beyond > 0 && <span className="bg-[var(--gm-over)]" style={{ width: `${bar.beyond}%` }} />}
          {bar.unsettled > 0 && <span className="bg-[var(--gm-accent)] opacity-30" style={{ width: `${bar.unsettled}%` }} />}
        </div>
        {bar.target != null && (
          <span className="absolute inset-y-0 w-0.5 -translate-x-1/2 rounded bg-[var(--gm-text)] ring-2 ring-[var(--gm-card)]" style={{ left: `${bar.target}%` }} />
        )}
      </div>
      <div className="relative mt-1 flex h-4 justify-between text-xs tabular-nums text-[var(--gm-text-muted)]">
        <span>0%</span>
        {bar.target != null && (
          <span className="absolute whitespace-nowrap font-medium text-[var(--gm-text-secondary)]" style={{ left: `${at}%`, transform: "translateX(-50%)" }}>
            Target {formatPercentage(period.targetPercentage!)}
          </span>
        )}
        <span>{bar.scale}%</span>
      </div>
      {bar.unsettled > 0 && <p className="mt-1.5 text-xs text-[var(--gm-text-muted)]">The lighter part is food that might count and isn&apos;t settled yet.</p>}
    </div>
  );
}
