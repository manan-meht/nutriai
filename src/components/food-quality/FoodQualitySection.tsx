"use client";

import { useId, useState } from "react";

import { WHAT_COUNTS_TEXT, coverageText, formatPercentage, percentageRange, statusLine, type FoodQualityView } from "@nutriai/dashboard-core";

import { Arrow, card, primaryAction, quietButton } from "@/components/guidance/ui";

import { FoodQualityDetail } from "./FoodQualityDetail";
import { GoalEditor } from "./GoalEditor";
import { kcal, StatusPill, TargetBar, useFoodQualityAction, type FoodQualityTarget } from "./parts";

// Food Quality on a dashboard: the card, its detail view, and turning it on.
// The server page loads the view and passes it in, already limited to what
// this reader may see; every action checks again.

function SetUpCard({ view, target }: { view: FoodQualityView; target: FoodQualityTarget }) {
  const [open, setOpen] = useState(false);
  const { run, pending, error } = useFoodQualityAction(target);
  const id = useId();
  const { permissions, goal } = view;
  // Nothing to offer someone who can't switch it on.
  if (!permissions.enable) return null;
  return (
    <section className={card} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} className="text-xl font-bold tracking-tight text-[var(--gm-text)]">
        Food Quality
      </h2>
      <p className="mt-2 text-sm text-[var(--gm-text-secondary)]">
        See what share of {view.name ? `${view.name}'s` : "your"} calories comes from discretionary foods, against a target {view.name ? "you choose together" : "you choose"}. {WHAT_COUNTS_TEXT}
      </p>
      {open ? (
        <div className="mt-5 border-t border-[var(--gm-border)] pt-5">
          <GoalEditor
            id={id}
            initialPercentage={goal?.targetPercentage ?? 10}
            initialClientCanEdit={goal?.clientCanEdit}
            lockLabel={permissions.lock ? `Let ${view.name ?? "them"} change this target` : undefined}
            dailyCalorieGoal={view.dailyCalorieGoal}
            submitLabel="Turn on Food Quality"
            isOn={false}
            pending={pending}
            error={error}
            onCancel={() => setOpen(false)}
            onSave={(change) => run("fq-goal", change, () => setOpen(false))}
          />
        </div>
      ) : (
        <button type="button" onClick={() => setOpen(true)} className={`${primaryAction} mt-4`}>
          {goal ? "Turn it back on" : "Set a target"}
        </button>
      )}
    </section>
  );
}

export function FoodQualitySection({ view, target }: { view: FoodQualityView; target: FoodQualityTarget }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (view.state === "off" || !view.data) return <SetUpCard view={view} target={target} />;

  const week = view.data.sevenDays;
  const insight = view.data.insights[0]?.text;
  const coverage = coverageText(week);
  return (
    <section id="food-quality" className={`${card} scroll-mt-28`} aria-labelledby={`${id}-title`}>
      <div className="flex items-baseline justify-between gap-3">
        <h2 id={`${id}-title`} className="text-xl font-bold tracking-tight text-[var(--gm-text)]">
          Food Quality
        </h2>
        <span className="text-sm text-[var(--gm-text-secondary)]">Last 7 days</span>
      </div>

      <div className="mt-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-3xl font-bold tracking-tight text-[var(--gm-text)] sm:text-4xl">{percentageRange(week) ?? "–"}</p>
          <p className="mt-0.5 text-[var(--gm-text-secondary)]">discretionary calories</p>
          {week.targetPercentage != null && <p className="mt-1 text-sm text-[var(--gm-text-secondary)]">Target: Stay under {formatPercentage(week.targetPercentage)}</p>}
        </div>
        <StatusPill status={week.status} />
      </div>
      <div className="mt-4">
        <TargetBar period={week} />
      </div>
      <p className="mt-4 text-sm text-[var(--gm-text-secondary)]">
        <span className="font-medium text-[var(--gm-text)]">{kcal(week.discretionaryKcal)}</span> discretionary of <span className="font-medium text-[var(--gm-text)]">{kcal(week.totalKcal)}</span> in total
      </p>
      <p className="mt-3 text-[var(--gm-text)]">{insight ?? statusLine(week, view)}</p>
      {coverage && <p className="mt-2 text-xs text-[var(--gm-text-muted)]">{coverage}</p>}
      <button type="button" onClick={() => setOpen(true)} className={`${quietButton} mt-4`}>
        View breakdown <Arrow />
      </button>
      {open && <FoodQualityDetail view={view} target={target} onClose={() => setOpen(false)} />}
    </section>
  );
}
