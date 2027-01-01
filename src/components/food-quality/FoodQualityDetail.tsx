"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import {
  DISCRETIONARY_TYPES,
  WHAT_COUNTS_SEPARATE_TEXT,
  WHAT_COUNTS_TEXT,
  addDays,
  formatPercentage,
  percentageRange,
  planningBudget,
  statusLine,
  targetOwnershipText,
  type FoodQualityActionResult,
  type FoodQualityCategoryTotal,
  type FoodQualityContributor,
  type FoodQualityMealDetail,
  type FoodQualityPeriod,
  type FoodQualityRange,
  type FoodQualityView,
} from "@nutriai/dashboard-core";

import { foodQualityAction } from "@/app/actions/food-quality";
import { formatDay } from "@/components/guidance/GuidanceToday";
import { card, Chevron, quietButton } from "@/components/guidance/ui";

import { GoalEditor } from "./GoalEditor";
import { MealClassification, QuestionCard, type MealContext } from "./MealClassification";
import { chip, ErrorText, field, kcal, secondaryButton, StatusPill, TargetBar, useFoodQualityAction, type FoodQualityTarget } from "./parts";
import { TrendChart } from "./TrendChart";

// The full picture, opened in place over the dashboard rather than on a page
// of its own: each page route costs the Worker about 1.5 MB. A native dialog
// keeps focus inside it and closes with Escape.

type Days = "7" | "30" | "custom";

const SHOW_FIRST = 5;
const QUESTIONS_FIRST = 3;

function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  const id = useId();
  return (
    <section className={card} aria-labelledby={id}>
      <div className="mb-4 flex items-baseline justify-between gap-3">
        <h3 id={id} className="text-lg font-bold tracking-tight text-[var(--gm-text)]">
          {title}
        </h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Figure({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div>
      <dt className="text-sm text-[var(--gm-text-secondary)]">{label}</dt>
      <dd className="mt-0.5 text-lg font-semibold text-[var(--gm-text)]">{value}</dd>
      {sub && <dd className="text-xs text-[var(--gm-text-muted)]">{sub}</dd>}
    </div>
  );
}

function Summary({ view, period }: { view: FoodQualityView; period: FoodQualityPeriod }) {
  const target = period.targetPercentage;
  const budget = target == null ? null : planningBudget(view.dailyCalorieGoal, target);
  return (
    <section className={card} aria-label="Summary">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-4xl font-bold tracking-tight text-[var(--gm-text)] sm:text-5xl">{percentageRange(period) ?? "–"}</p>
          <p className="mt-1 text-[var(--gm-text-secondary)]">
            discretionary calories
            {target != null && ` · target under ${formatPercentage(target)}`}
          </p>
        </div>
        <StatusPill status={period.status} />
      </div>
      <div className="mt-5">
        <TargetBar period={period} />
      </div>
      <p className="mt-4 text-[var(--gm-text)]">{statusLine(period, view)}</p>
      <dl className="mt-5 grid grid-cols-2 gap-x-4 gap-y-4 border-t border-[var(--gm-border)] pt-5 sm:grid-cols-3">
        <Figure label="Discretionary calories" value={kcal(period.discretionaryKcal)} sub={period.unknownKcal > 0 ? `${kcal(period.unknownKcal)} not settled yet` : undefined} />
        <Figure label="Total calories" value={kcal(period.totalKcal)} />
        {budget && <Figure label="Daily planning budget" value={`Up to ${kcal(budget.dailyKcal)}`} />}
        {budget && <Figure label="Weekly planning budget" value={`Up to ${kcal(budget.weeklyKcal)}`} />}
        <Figure
          label="Meals logged"
          value={`${period.loggedDays} of ${period.days} days`}
          sub={period.classifiedShare == null ? undefined : `${Math.floor(period.classifiedShare * 100)}% of calories classified`}
        />
      </dl>
      <p className="mt-4 text-xs text-[var(--gm-text-muted)]">
        {budget
          ? "The budgets come from the daily calorie goal, for planning. The percentage is worked out from the calories actually logged, and there's no need to use the whole budget."
          : "Set a daily calorie goal to see the target in calories."}
        {period.targetChanged && " The target changed during these days, so this is their average, weighted by what was logged."}
      </p>
    </section>
  );
}

/** A ranked bar: length is the share of the largest. */
function RankBar({ share }: { share: number }) {
  return (
    <span className="mt-2 block h-1.5 overflow-hidden rounded-full bg-[var(--gm-track)]" aria-hidden="true">
      <span className="block h-full rounded-full bg-[var(--gm-accent)]" style={{ width: `${Math.max(1, share * 100)}%` }} />
    </span>
  );
}

function Contributors({ list, meals, context }: { list: FoodQualityContributor[]; meals: Record<string, FoodQualityMealDetail>; context: MealContext }) {
  const [open, setOpen] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const id = useId();
  if (list.length === 0) return <p className="text-sm text-[var(--gm-text-secondary)]">No discretionary foods in these days.</p>;
  const most = list[0].discretionaryKcal;
  return (
    <>
      <ol className="divide-y divide-[var(--gm-border)]">
        {(all ? list : list.slice(0, SHOW_FIRST)).map((c) => {
          const expanded = open === c.key;
          const shown = c.mealIds.map((m) => meals[m]).filter(Boolean);
          return (
            <li key={c.key} className="py-3 first:pt-0 last:pb-0">
              <button
                type="button"
                aria-expanded={expanded}
                aria-controls={`${id}-${c.key}`}
                onClick={() => setOpen(expanded ? null : c.key)}
                className="w-full rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--gm-accent)]"
              >
                <span className="flex items-center justify-between gap-3">
                  <span className="min-w-0">
                    <span className="block font-medium text-[var(--gm-text)]">{c.name}</span>
                    <span className="block text-sm text-[var(--gm-text-secondary)]">{c.times === 1 ? "Once" : `${c.times} times`}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5 tabular-nums text-[var(--gm-text)]">
                    {kcal(c.discretionaryKcal)}
                    <Chevron direction={expanded ? "up" : "down"} className="text-[var(--gm-text-muted)]" />
                  </span>
                </span>
                <RankBar share={c.discretionaryKcal / most} />
              </button>
              {expanded && (
                <div id={`${id}-${c.key}`} className="mt-3 space-y-3">
                  {shown.map((m) => (
                    <MealClassification key={m.mealId} meal={m} context={context} />
                  ))}
                  {c.times > shown.length && <p className="text-xs text-[var(--gm-text-muted)]">Showing the {shown.length} most recent of {c.times}.</p>}
                </div>
              )}
            </li>
          );
        })}
      </ol>
      {list.length > SHOW_FIRST && (
        <button type="button" onClick={() => setAll(!all)} className={`${quietButton} mt-3`}>
          {all ? "Show fewer" : `Show all ${list.length}`}
        </button>
      )}
    </>
  );
}

function Categories({ list }: { list: FoodQualityCategoryTotal[] }) {
  if (list.length === 0) return <p className="text-sm text-[var(--gm-text-secondary)]">Nothing to group in these days.</p>;
  const missing = DISCRETIONARY_TYPES.filter((t) => t.id !== "other" && !list.some((c) => c.type === t.id)).map((t) => t.label.toLowerCase());
  return (
    <>
      <ul className="space-y-4">
        {list.map((c) => (
          <li key={c.type}>
            <span className="flex items-baseline justify-between gap-3 text-sm">
              <span className="font-medium text-[var(--gm-text)]">{c.label}</span>
              <span className="tabular-nums text-[var(--gm-text-secondary)]">
                {kcal(c.kcal)} · {Math.round(c.share * 100)}%
              </span>
            </span>
            <RankBar share={c.kcal / list[0].kcal} />
          </li>
        ))}
      </ul>
      {missing.length > 0 && <p className="mt-4 text-xs text-[var(--gm-text-muted)]">None from {missing.join(", ")}.</p>}
    </>
  );
}

function TargetSection({ view, target, onChanged }: { view: FoodQualityView; target: FoodQualityTarget; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const { run, pending, error } = useFoodQualityAction(target, onChanged);
  const { goal, permissions, goalHistory } = view;
  const id = useId();
  const canEdit = permissions.setTarget || permissions.enable;

  return (
    <Section
      title="Target"
      aside={
        canEdit && goal?.enabled && !editing ? (
          <button type="button" onClick={() => setEditing(true)} className={quietButton}>
            Change
          </button>
        ) : undefined
      }
    >
      {editing ? (
        <GoalEditor
          id={id}
          initialPercentage={goal?.targetPercentage ?? 10}
          initialClientCanEdit={goal?.clientCanEdit}
          lockLabel={permissions.lock ? `Let ${view.name ?? "them"} change this target` : undefined}
          dailyCalorieGoal={view.dailyCalorieGoal}
          submitLabel="Save target"
          isOn={!!goal?.enabled}
          canTurnOff={permissions.enable && !!goal?.enabled}
          turnOffLabel="Turn off Food Quality"
          pending={pending}
          error={error}
          note="A new target applies from today. Earlier days keep the target they had."
          onCancel={() => setEditing(false)}
          onSave={(change) => run("fq-goal", change, () => setEditing(false))}
        />
      ) : (
        goal && (
          <>
            <p className="text-2xl font-bold tracking-tight text-[var(--gm-text)]">Under {formatPercentage(goal.targetPercentage)}</p>
            <p className="mt-1 text-sm text-[var(--gm-text-secondary)]">{targetOwnershipText(view)}</p>
          </>
        )
      )}
      {goalHistory.length > 1 && (
        <div className="mt-4 border-t border-[var(--gm-border)] pt-3">
          <button type="button" aria-expanded={historyOpen} aria-controls={`${id}-history`} onClick={() => setHistoryOpen(!historyOpen)} className={quietButton}>
            {historyOpen ? "Hide target history" : "Target history"}
          </button>
          {historyOpen && (
            <ol id={`${id}-history`} className="mt-3 space-y-2.5">
              {goalHistory.map((g) => (
                <li key={g.id} className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="text-[var(--gm-text)]">
                    <span className="font-medium">{g.enabled ? `Under ${formatPercentage(g.targetPercentage)}` : "Switched off"}</span>
                    <span className="text-[var(--gm-text-secondary)]"> by {g.setByText}</span>
                  </span>
                  <span className="shrink-0 text-[var(--gm-text-secondary)]">{g.to == null ? `Since ${formatDay(g.from)}` : g.from === g.to ? `${formatDay(g.from)}, replaced that day` : `From ${formatDay(g.from)}`}</span>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </Section>
  );
}

function SavedFoods({ view, target, onChanged }: { view: FoodQualityView; target: FoodQualityTarget; onChanged: () => void }) {
  const { run, pending, error } = useFoodQualityAction(target, onChanged);
  const foods = view.data!.savedFoods;
  if (foods.length === 0) return null;
  return (
    <Section title="Saved foods">
      <p className="-mt-2 mb-4 text-sm text-[var(--gm-text-secondary)]">Used for {view.name ? `${view.name}'s` : "your"} future meals, so the same question isn&apos;t asked twice.</p>
      <ul className="divide-y divide-[var(--gm-border)]">
        {foods.map((f) => (
          <li key={f.id} className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
            <span className="min-w-0 text-sm">
              <span className="block font-medium text-[var(--gm-text)]">{f.name}</span>
              <span className="block text-[var(--gm-text-secondary)]">
                {f.detail} · confirmed by {f.byText}
              </span>
            </span>
            {view.permissions.correct && (
              <button type="button" disabled={pending} onClick={() => run("fq-forget", { ruleId: f.id })} className={quietButton}>
                Forget<span className="sr-only"> {f.name}</span>
              </button>
            )}
          </li>
        ))}
      </ul>
      <ErrorText>{error}</ErrorText>
    </Section>
  );
}

function CoachNotes({ view }: { view: FoodQualityView }) {
  const { opportunities, insights, frequentFoods, sevenDays, previousSevenDays, thirtyDays } = view.data!;
  // The opportunities already include the insights that suggest a change.
  const points = [...opportunities, ...insights.filter((i) => i.kind === "progress" || i.kind === "encouragement").map((i) => i.text)];
  const figure = (p: FoodQualityPeriod) => percentageRange(p) ?? "No meals";
  return (
    <Section title="For your next check-in">
      <dl className="grid grid-cols-3 gap-4">
        <Figure label="This week" value={figure(sevenDays)} />
        <Figure label="Week before" value={figure(previousSevenDays)} />
        <Figure label="30 days" value={figure(thirtyDays)} />
      </dl>
      {points.length > 0 && (
        <ul className="mt-5 list-disc space-y-2 pl-5 text-sm text-[var(--gm-text)] marker:text-[var(--gm-text-muted)]">
          {points.map((o) => (
            <li key={o}>{o}</li>
          ))}
        </ul>
      )}
      {frequentFoods.length > 0 && (
        <p className="mt-5 text-sm text-[var(--gm-text-secondary)]">
          <span className="font-medium text-[var(--gm-text)]">Most frequent in 30 days:</span> {frequentFoods.map((f) => `${f.name} (${f.times})`).join(", ")}.
        </p>
      )}
    </Section>
  );
}

function Corrections({ view }: { view: FoodQualityView }) {
  const list = view.data!.corrections;
  const [open, setOpen] = useState(false);
  const id = useId();
  if (list.length === 0) return null;
  return (
    <section className={card}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center justify-between gap-3 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--gm-accent)]"
      >
        <h3 className="text-lg font-bold tracking-tight text-[var(--gm-text)]">Corrections</h3>
        <span className="flex items-center gap-1.5 text-sm text-[var(--gm-text-secondary)]">
          {list.length}
          <Chevron direction={open ? "up" : "down"} />
        </span>
      </button>
      {open && (
        <ul id={id} className="mt-4 divide-y divide-[var(--gm-border)]">
          {list.map((c) => (
            <li key={c.id} className="py-3 text-sm first:pt-0 last:pb-0">
              <p className="font-medium text-[var(--gm-text)]">{c.foodName}</p>
              <p className="mt-0.5 text-[var(--gm-text-secondary)]">
                {c.from} → {c.to}
              </p>
              <p className="mt-0.5 text-xs text-[var(--gm-text-muted)]">
                By {c.byText}, {formatDay(c.at.slice(0, 10))}
                {c.appliesToFuture && " · used for future meals"}
                {c.reason && ` · ${c.reason}`}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function FoodQualityDetail({ view, target, onClose }: { view: FoodQualityView; target: FoodQualityTarget; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [days, setDays] = useState<Days>("7");
  const [from, setFrom] = useState(addDays(view.today, -29));
  const [to, setTo] = useState(view.today);
  const [custom, setCustom] = useState<FoodQualityRange | null>(null);
  const [rangeError, setRangeError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [allQuestions, setAllQuestions] = useState(false);
  const id = useId();

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (!el.open) el.showModal();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = overflow;
    };
  }, []);

  async function loadRange(range: { from: string; to: string }) {
    setRangeError(null);
    setLoading(true);
    try {
      const result: FoodQualityActionResult<{ range: FoodQualityRange }> = await foodQualityAction(target.surface, target.contactId, "fq-range", range);
      if (result.ok) setCustom(result.range);
      else setRangeError(result.message);
    } catch {
      setRangeError("Those dates couldn't be loaded. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  const data = view.data!;
  // A correction changes the custom dates too, and the page's own refresh
  // doesn't reach them.
  const onChanged = () => {
    if (custom) void loadRange({ from: custom.period.from, to: custom.period.to });
  };
  const key = days === "7" ? ("sevenDays" as const) : ("thirtyDays" as const);
  const shown: FoodQualityRange =
    days === "custom" && custom
      ? custom
      : { period: data[key], trend: days === "7" ? data.trend.slice(-7) : data.trend, contributors: data.contributors[key], categories: data.categories[key], meals: data.meals };
  const waiting = days === "custom" && !custom;

  const context: MealContext = {
    target,
    timezone: view.timezone,
    canCorrect: view.permissions.correct,
    canReview: view.permissions.review,
    savedFor: view.reader === "self" ? "you" : (view.name ?? "them"),
    onChanged,
  };
  const reviewing = data.toReview.map((m) => data.meals[m]).filter(Boolean);
  const questions = view.permissions.correct ? reviewing.filter((m) => m.question) : [];
  // What's left for a coach to look at without a question to answer.
  const unsettled = view.permissions.review ? reviewing.filter((m) => !m.question) : [];

  return (
    <dialog
      ref={dialog}
      aria-labelledby={`${id}-title`}
      onClose={onClose}
      className="m-0 h-dvh max-h-none w-full max-w-none overflow-y-auto overscroll-contain bg-[var(--gm-page)] p-0 text-[var(--gm-text)]"
    >
      <header className="sticky top-0 z-10 border-b border-[var(--gm-border)] bg-[var(--gm-page)]">
        <div className="mx-auto flex h-16 max-w-3xl items-center gap-3 px-4 sm:px-6">
          <button
            type="button"
            onClick={() => dialog.current?.close()}
            aria-label="Close Food Quality"
            className="-ml-2 rounded-lg p-2 text-[var(--gm-text-secondary)] hover:text-[var(--gm-text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--gm-accent)]"
          >
            <svg width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
            </svg>
          </button>
          <h2 id={`${id}-title`} className="text-lg font-semibold tracking-tight">
            {view.name ? `${view.name}'s Food Quality` : "Food Quality"}
          </h2>
        </div>
      </header>

      <div className="mx-auto max-w-3xl space-y-5 px-4 pb-16 pt-5 sm:px-6">
        <div role="group" aria-label="Dates" className="flex flex-wrap gap-2">
          {(["7", "30", "custom"] as const).map((d) => (
            <button key={d} type="button" aria-pressed={days === d} onClick={() => setDays(d)} className={chip(days === d)}>
              {d === "custom" ? "Choose dates" : `${d} days`}
            </button>
          ))}
        </div>
        {days === "custom" && (
          <form
            className="flex flex-wrap items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              void loadRange({ from, to });
            }}
          >
            <div>
              <label htmlFor={`${id}-from`} className="mb-1 block text-xs text-[var(--gm-text-secondary)]">
                From
              </label>
              <input id={`${id}-from`} type="date" required max={to || view.today} value={from} onChange={(e) => setFrom(e.target.value)} className={field} />
            </div>
            <div>
              <label htmlFor={`${id}-to`} className="mb-1 block text-xs text-[var(--gm-text-secondary)]">
                To
              </label>
              <input id={`${id}-to`} type="date" required min={from || undefined} max={view.today} value={to} onChange={(e) => setTo(e.target.value)} className={field} />
            </div>
            <button type="submit" disabled={loading} className={secondaryButton}>
              {loading ? "Loading…" : "Show"}
            </button>
            <ErrorText>{rangeError}</ErrorText>
          </form>
        )}

        {!waiting && (
          <div className={`space-y-5 transition-opacity ${loading ? "opacity-60" : ""}`} aria-busy={loading}>
            <Summary view={view} period={shown.period} />
            {view.role === "coach" ? (
              <CoachNotes view={view} />
            ) : days === "7" && data.insights.length > 0 && (
              <ul className="space-y-3 rounded-2xl border border-[var(--gm-accent-border)] bg-[var(--gm-accent-soft)] p-5 text-[var(--gm-text)]">
                {data.insights.map((i) => (
                  <li key={i.id}>{i.text}</li>
                ))}
              </ul>
            )}
            <Section title="Day by day">
              <TrendChart key={`${shown.period.from}-${shown.period.to}`} points={shown.trend} />
            </Section>
            <Section title="Biggest contributors">
              <Contributors key={days} list={shown.contributors} meals={shown.meals} context={context} />
            </Section>
            <Section title="By kind of food">
              <Categories list={shown.categories} />
            </Section>
          </div>
        )}

        {questions.length > 0 && (
          <Section title="Settle these to get a clearer figure">
            <div className="space-y-3">
              {(allQuestions ? questions : questions.slice(0, QUESTIONS_FIRST)).map((m) => (
                <QuestionCard key={m.mealId} meal={m} context={context} />
              ))}
            </div>
            {questions.length > QUESTIONS_FIRST && !allQuestions && (
              <button type="button" onClick={() => setAllQuestions(true)} className={`${quietButton} mt-3`}>
                Show {questions.length - QUESTIONS_FIRST} more
              </button>
            )}
          </Section>
        )}
        {unsettled.length > 0 && (
          <Section title="Meals to review">
            <div className="space-y-3">
              {unsettled.map((m) => (
                <MealClassification key={m.mealId} meal={m} context={context} />
              ))}
            </div>
          </Section>
        )}
        <TargetSection view={view} target={target} onChanged={onChanged} />
        <SavedFoods view={view} target={target} onChanged={onChanged} />
        <Corrections view={view} />

        <details className={`${card} group`}>
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-lg text-lg font-bold tracking-tight focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--gm-accent)] [&::-webkit-details-marker]:hidden">
            What counts?
            <Chevron direction="down" className="text-[var(--gm-text-secondary)] group-open:-rotate-90" />
          </summary>
          <p className="mt-3 text-[var(--gm-text-secondary)]">{WHAT_COUNTS_TEXT}</p>
          <p className="mt-3 text-[var(--gm-text-secondary)]">{WHAT_COUNTS_SEPARATE_TEXT}</p>
        </details>
        <p className="px-1 text-xs text-[var(--gm-text-muted)]">Calories are estimates from photos and descriptions.</p>
      </div>
    </dialog>
  );
}
