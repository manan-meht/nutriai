"use client";

import { useId, useState, type KeyboardEvent, type PointerEvent } from "react";

import { chartMax, formatPercentage, type FoodQualityTrendPoint } from "@nutriai/dashboard-core";

import { dayOfMonth, weekdayShort } from "@/components/guidance/ui";
import { formatDay } from "@/components/guidance/GuidanceToday";

// Each day as a column, the rolling seven days as a line over them, and the
// target as a dashed line. One colour in two strengths: the line is the one
// to read, and the columns show what it's made of. A day with nothing logged
// has no column; a logged day at zero has a sliver, so the two don't look
// the same.

const W = 100;
const H = 100;

/** Line segments over the days that have a value: gaps stay gaps. */
function segments(points: FoodQualityTrendPoint[], value: (p: FoodQualityTrendPoint) => number | null, y: (n: number) => number): string[] {
  const out: string[] = [];
  let current: string[] = [];
  points.forEach((p, i) => {
    const v = value(p);
    if (v == null) {
      if (current.length) out.push(current.join(" "));
      current = [];
      return;
    }
    current.push(`${((i + 0.5) / points.length) * W},${y(v)}`);
  });
  if (current.length) out.push(current.join(" "));
  return out;
}

/** The target in steps, so a day is only ever held to its own target. */
function targetSteps(points: FoodQualityTrendPoint[], y: (n: number) => number): string[] {
  const out: string[] = [];
  let from = 0;
  for (let i = 1; i <= points.length; i++) {
    if (i < points.length && points[i].target === points[from].target) continue;
    const target = points[from].target;
    if (target != null) out.push(`${(from / points.length) * W},${y(target)} ${(i / points.length) * W},${y(target)}`);
    from = i;
  }
  return out;
}

export function TrendChart({ points }: { points: FoodQualityTrendPoint[] }) {
  const [picked, setPicked] = useState<number | null>(null);
  const id = useId();
  const n = points.length;
  const max = chartMax(points);
  const y = (v: number) => H - (Math.min(v, max) / max) * H;
  const target = points.at(-1)?.target ?? null;
  // Until one is picked, the newest day with anything logged.
  const latest = points.findLastIndex((p) => p.percentage != null);
  const shown = picked != null && picked < n ? picked : latest;
  const day = points[shown];

  if (latest < 0) return <p className="text-sm text-[var(--gm-text-secondary)]">No meals logged in these days.</p>;

  function onPointer(e: PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    setPicked(Math.max(0, Math.min(n - 1, Math.floor(((e.clientX - box.left) / box.width) * n))));
  }
  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    const step = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
    if (!step) return;
    e.preventDefault();
    setPicked(Math.max(0, Math.min(n - 1, shown + step)));
  }

  const every = n <= 7 ? 1 : Math.ceil(n / 6);
  return (
    <div>
      {/* The reading for one day, in place of a floating tooltip: it works by
          touch, and nothing covers the chart. */}
      <p className="min-h-10 text-sm text-[var(--gm-text-secondary)]" aria-live="polite">
        <span className="font-semibold text-[var(--gm-text)]">{day.percentage == null ? "Nothing logged" : formatPercentage(day.percentage)}</span> on {formatDay(day.date)}
        {day.rolling != null && (
          <>
            {" · "}
            <span className="font-semibold text-[var(--gm-text)]">{formatPercentage(day.rolling)}</span> over the 7 days to then
          </>
        )}
        {day.target != null && <> · target {formatPercentage(day.target)}</>}
      </p>

      <div className="mt-3 flex gap-2">
        <div className="relative h-44 w-8 shrink-0 text-right text-xs tabular-nums text-[var(--gm-text-muted)]" aria-hidden="true">
          <span className="absolute right-0 top-0 -translate-y-1/2">{max}%</span>
          <span className="absolute right-0 top-1/2 -translate-y-1/2">{max / 2}%</span>
          <span className="absolute bottom-0 right-0 translate-y-1/2">0%</span>
        </div>
        <div className="min-w-0 flex-1">
          <div
            role="group"
            tabIndex={0}
            aria-label={`Discretionary percentage by day, ${n} days. Use the left and right arrow keys to read each day.`}
            aria-describedby={`${id}-key`}
            onPointerMove={onPointer}
            onPointerDown={onPointer}
            onPointerLeave={(e) => e.pointerType === "mouse" && setPicked(null)}
            onKeyDown={onKey}
            className="relative h-44 touch-pan-y rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--gm-accent)]"
          >
            <div className="absolute inset-x-0 top-0 border-t border-[var(--gm-border)]" />
            <div className="absolute inset-x-0 top-1/2 border-t border-[var(--gm-border)]" />
            <div className="absolute inset-x-0 bottom-0 border-t border-[var(--gm-border-strong)]" />
            {picked != null && <div className="absolute inset-y-0 w-px bg-[var(--gm-border-strong)]" style={{ left: `${((shown + 0.5) / n) * 100}%` }} />}
            <div className="absolute inset-0 flex items-end">
              {points.map((p, i) => (
                <div key={p.date} className="flex h-full flex-1 items-end justify-center px-px">
                  {p.percentage != null && (
                    <div
                      className={`w-full max-w-5 rounded-t bg-[var(--gm-accent)] ${i === picked ? "opacity-60" : "opacity-35"}`}
                      style={{ height: `max(2px, ${(Math.min(p.percentage, max) / max) * 100}%)` }}
                    />
                  )}
                </div>
              ))}
            </div>
            <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
              {targetSteps(points, y).map((s) => (
                <polyline key={s} points={s} fill="none" stroke="var(--gm-text-secondary)" strokeWidth="1.5" strokeDasharray="6 4" vectorEffect="non-scaling-stroke" />
              ))}
              {segments(points, (p) => p.rolling, y).map((s) => (
                <polyline key={s} points={s} fill="none" stroke="var(--gm-accent)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
              ))}
            </svg>
            {day.rolling != null && (
              <span
                className="absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--gm-accent)] ring-2 ring-[var(--gm-card)]"
                style={{ left: `${((shown + 0.5) / n) * 100}%`, top: `${y(day.rolling)}%` }}
              />
            )}
          </div>
          <div className="mt-2 flex text-xs tabular-nums text-[var(--gm-text-muted)]" aria-hidden="true">
            {points.map((p, i) => (
              <span key={p.date} className="flex-1 whitespace-nowrap text-center">
                {n <= 7 ? weekdayShort(p.date) : (n - 1 - i) % every === 0 ? <span className="inline-block w-0 [&>span]:-translate-x-1/2"><span className="inline-block">{dayOfMonth(p.date)}</span></span> : ""}
              </span>
            ))}
          </div>
        </div>
      </div>

      <ul id={`${id}-key`} className="mt-4 flex flex-wrap gap-x-5 gap-y-1.5 text-xs text-[var(--gm-text-secondary)]">
        <li className="flex items-center gap-2">
          <span className="h-3 w-2.5 rounded-t-sm bg-[var(--gm-accent)] opacity-35" aria-hidden="true" /> Each day
        </li>
        <li className="flex items-center gap-2">
          <span className="h-0.5 w-5 rounded bg-[var(--gm-accent)]" aria-hidden="true" /> 7-day average
        </li>
        {target != null && (
          <li className="flex items-center gap-2">
            <span className="w-5 border-t-2 border-dashed border-[var(--gm-text-secondary)]" aria-hidden="true" /> Target {formatPercentage(target)}
          </li>
        )}
      </ul>

      <details className="mt-3 text-sm">
        <summary className="inline-block cursor-pointer rounded text-xs font-medium text-[var(--gm-accent-text)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--gm-accent)]">
          See the numbers
        </summary>
        <div className="mt-2 max-h-64 overflow-y-auto">
          <table className="w-full text-left text-xs tabular-nums text-[var(--gm-text-secondary)]">
            <thead className="text-[var(--gm-text-muted)]">
              <tr>
                <th className="py-1 font-medium">Day</th>
                <th className="py-1 text-right font-medium">That day</th>
                <th className="py-1 text-right font-medium">7-day average</th>
                <th className="py-1 text-right font-medium">Target</th>
              </tr>
            </thead>
            <tbody>
              {[...points].reverse().map((p) => (
                <tr key={p.date} className="border-t border-[var(--gm-border)]">
                  <th scope="row" className="py-1.5 font-normal">{formatDay(p.date)}</th>
                  <td className="py-1.5 text-right">{p.percentage == null ? "Not logged" : `${formatPercentage(p.percentage)}${p.incomplete ? " or more" : ""}`}</td>
                  <td className="py-1.5 text-right">{p.rolling == null ? "–" : formatPercentage(p.rolling)}</td>
                  <td className="py-1.5 text-right">{p.target == null ? "–" : formatPercentage(p.target)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
