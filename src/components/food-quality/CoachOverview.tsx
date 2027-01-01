"use client";

import { useId, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import {
  OVERVIEW_SORTS,
  STATUS_LABELS,
  arrangeClients,
  formatPercentage,
  statusTone,
  type FoodQualityActionResult,
  type FoodQualityClientRow,
  type FoodQualityOverview,
  type OverviewSort,
} from "@nutriai/dashboard-core";

import { foodQualityCoachAction } from "@/app/actions/food-quality";
import { card, quietButton } from "@/components/guidance/ui";

import { GoalEditor, type GoalChange } from "./GoalEditor";
import { field } from "./parts";

// Every client's Food Quality in one table, with the coach's default for new
// clients and one target for several clients at once.

const EMPTY: Partial<Record<OverviewSort, string>> = {
  improving: "Nobody's percentage has come down clearly since last week.",
  declining: "Nobody's percentage has gone up clearly since last week.",
  incomplete: "Every tracked client's meals are fully classified this week.",
  to_review: "No foods are waiting to be reviewed.",
};

const names = (rows: FoodQualityClientRow[]) => {
  const list = rows.map((r) => r.name);
  return list.length <= 3 ? list.join(", ") : `${list.slice(0, 2).join(", ")} and ${list.length - 2} more`;
};

function weekText(row: FoodQualityClientRow): string {
  const week = row.sevenDays;
  if (week?.percentage == null) return "–";
  const low = formatPercentage(week.percentage);
  const high = formatPercentage(week.maxPercentage ?? week.percentage);
  return low === high ? low : `${low} to ${high}`;
}

function Status({ row }: { row: FoodQualityClientRow }) {
  if (!row.enabled || !row.status) return <span className="text-[var(--gm-text-muted)]">{row.targetPercentage == null ? "Not set up" : "Off"}</span>;
  const dot = { good: "bg-[var(--gm-accent)]", attention: "bg-[var(--gm-over)]", neutral: "bg-[var(--gm-text-muted)]" }[statusTone(row.status)];
  const notes = [
    row.trend && row.trend.direction !== "steady" ? `${row.trend.change > 0 ? "Up" : "Down"} ${Math.abs(row.trend.change)} points on last week` : null,
    row.mealsToReview > 0 ? `${row.mealsToReview} to review` : null,
    row.sharingPaused ? "Sharing paused" : null,
  ].filter(Boolean);
  return (
    <span>
      <span className="inline-flex items-center gap-2 whitespace-nowrap text-[var(--gm-text)]">
        <span className={`h-2 w-2 rounded-full ${dot}`} aria-hidden="true" />
        {STATUS_LABELS[row.status]}
      </span>
      {notes.length > 0 && <span className="block text-xs text-[var(--gm-text-muted)]">{notes.join(" · ")}</span>}
    </span>
  );
}

export function CoachOverview({ overview }: { overview: FoodQualityOverview }) {
  const router = useRouter();
  const id = useId();
  const [sort, setSort] = useState<OverviewSort>("furthest_above");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<"default" | "bulk" | null>(null);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const rows = arrangeClients(overview.clients, sort);
  const chosen = overview.clients.filter((c) => selected.has(c.clientId));
  const allShown = rows.length > 0 && rows.every((r) => selected.has(r.clientId));
  const replacing = chosen.filter((c) => c.enabled && c.individuallySet);
  const fallback = overview.coachDefault;

  function send(op: string, input: object, finished: (r: FoodQualityActionResult<{ updated?: number; failed?: number }> & { ok: true }) => void) {
    setError(null);
    setDone(null);
    startTransition(async () => {
      try {
        const result = await foodQualityCoachAction<{ updated?: number; failed?: number }>(op, input);
        if (!result.ok) return setError(result.message);
        finished(result);
        setEditing(null);
        router.refresh();
      } catch {
        setError("That didn't work. Please try again.");
      }
    });
  }

  const toggle = (clientId: string) => {
    const next = new Set(selected);
    if (!next.delete(clientId)) next.add(clientId);
    setSelected(next);
  };

  const open = (which: "default" | "bulk") => {
    setError(null);
    setDone(null);
    setEditing(which);
  };

  return (
    <section className={card} aria-labelledby={`${id}-title`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id={`${id}-title`} className="text-xl font-bold tracking-tight text-[var(--gm-text)]">
            Food Quality
          </h2>
          <p className="mt-1 text-sm text-[var(--gm-text-secondary)]">
            Share of calories from discretionary foods.{" "}
            {fallback?.enabled
              ? `New clients start with a target under ${formatPercentage(fallback.targetPercentage)}.`
              : "New clients start without a target."}{" "}
            {editing !== "default" && (
              <button type="button" onClick={() => open("default")} className={quietButton}>
                Change default
              </button>
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <label htmlFor={`${id}-sort`} className="text-sm text-[var(--gm-text-secondary)]">
            Show
          </label>
          <select id={`${id}-sort`} value={sort} onChange={(e) => setSort(e.target.value as OverviewSort)} className={`${field} !w-auto`}>
            {OVERVIEW_SORTS.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {editing === "default" && (
        <div className="mt-5 rounded-xl border border-[var(--gm-border-strong)] p-4 sm:p-5">
          <h3 className="mb-4 font-semibold text-[var(--gm-text)]">Default for new clients</h3>
          <GoalEditor
            id={`${id}-default`}
            initialPercentage={fallback?.targetPercentage ?? 10}
            initialClientCanEdit={fallback?.clientCanEdit}
            lockLabel="Let new clients change their own target"
            submitLabel="Save default"
            isOn={!!fallback?.enabled}
            canTurnOff={!!fallback?.enabled}
            turnOffLabel="Stop using a default"
            pending={pending}
            error={error}
            note="This is only for clients you add from now on. Everyone you already have keeps their target."
            onCancel={() => setEditing(null)}
            onSave={(change: GoalChange) => send("fq-default", change, () => setDone(change.enabled ? `New clients will start with a target under ${formatPercentage(change.targetPercentage)}.` : "New clients will start without a target."))}
          />
        </div>
      )}

      {chosen.length > 0 && (
        <div className="mt-5 rounded-xl bg-[var(--gm-raised)] p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm font-medium text-[var(--gm-text)]">
              {chosen.length} {chosen.length === 1 ? "client" : "clients"} selected
            </p>
            <span className="flex gap-4">
              {editing !== "bulk" && (
                <button type="button" onClick={() => open("bulk")} className={quietButton}>
                  Set one target
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setSelected(new Set());
                  if (editing === "bulk") setEditing(null);
                }}
                className={quietButton}
              >
                Clear
              </button>
            </span>
          </div>
          {editing === "bulk" && (
            <div className="mt-4">
              <GoalEditor
                id={`${id}-bulk`}
                initialPercentage={fallback?.targetPercentage ?? 10}
                lockLabel="Let these clients change their own target"
                submitLabel={`Apply to ${chosen.length} ${chosen.length === 1 ? "client" : "clients"}`}
                isOn={false}
                canTurnOff={chosen.some((c) => c.enabled)}
                turnOffLabel="Turn off for these clients"
                pending={pending}
                error={error}
                note={replacing.length > 0 ? `This replaces the target you set individually for ${names(replacing)}. The old one stays in their history.` : undefined}
                onCancel={() => setEditing(null)}
                onSave={(change) =>
                  send("fq-bulk", { clientIds: chosen.map((c) => c.clientId), ...change }, (r) => {
                    setDone(`${r.updated ?? 0} updated.${r.failed ? ` ${r.failed} couldn't be changed, so please try those again.` : ""}`);
                    setSelected(new Set());
                  })
                }
              />
            </div>
          )}
        </div>
      )}
      {done && (
        <p role="status" className="mt-4 text-sm text-[var(--gm-accent-text)]">
          {done}
        </p>
      )}

      {rows.length === 0 ? (
        <p className="mt-6 text-sm text-[var(--gm-text-secondary)]">{EMPTY[sort] ?? "Add a client to get started."}</p>
      ) : (
        <table className="mt-5 w-full text-left text-sm">
          <thead className="text-xs text-[var(--gm-text-muted)]">
            <tr>
              <th className="w-8 pb-2">
                <input
                  type="checkbox"
                  aria-label="Select all clients shown"
                  checked={allShown}
                  onChange={() => setSelected(allShown ? new Set() : new Set(rows.map((r) => r.clientId)))}
                  className="h-4 w-4 align-middle accent-[var(--gm-accent)]"
                />
              </th>
              <th className="pb-2 font-medium">Client</th>
              <th className="pb-2 pl-3 text-right font-medium">Target</th>
              <th className="pb-2 pl-3 text-right font-medium">7 days</th>
              <th className="hidden pb-2 pl-3 text-right font-medium sm:table-cell">30 days</th>
              <th className="hidden pb-2 pl-6 font-medium sm:table-cell">Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.clientId} className="border-t border-[var(--gm-border)] align-top">
                <td className="py-3">
                  <input type="checkbox" aria-label={`Select ${row.name}`} checked={selected.has(row.clientId)} onChange={() => toggle(row.clientId)} className="h-4 w-4 align-middle accent-[var(--gm-accent)]" />
                </td>
                <th scope="row" className="py-3 font-medium">
                  <Link
                    href={`/gym/dashboard/clients/${row.clientId}#food-quality`}
                    className="rounded text-[var(--gm-text)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--gm-accent)]"
                  >
                    {row.name}
                  </Link>
                  <span className="mt-0.5 block font-normal sm:hidden">
                    <Status row={row} />
                  </span>
                </th>
                <td className="py-3 pl-3 text-right tabular-nums text-[var(--gm-text-secondary)]">{row.enabled && row.targetPercentage != null ? formatPercentage(row.targetPercentage) : "–"}</td>
                <td className="py-3 pl-3 text-right font-medium tabular-nums text-[var(--gm-text)]">{weekText(row)}</td>
                <td className="hidden py-3 pl-3 text-right tabular-nums text-[var(--gm-text-secondary)] sm:table-cell">{row.thirtyDays?.percentage == null ? "–" : formatPercentage(row.thirtyDays.percentage)}</td>
                <td className="hidden py-3 pl-6 sm:table-cell">
                  <Status row={row} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
