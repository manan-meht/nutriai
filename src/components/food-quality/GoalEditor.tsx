"use client";

import { useState } from "react";

import { FOOD_QUALITY_CONFIG, TARGET_PRESETS, parseTargetPercentage, planningBudgetText } from "@nutriai/dashboard-core";

import { primaryAction } from "@/components/guidance/ui";

import { chip, ErrorText, field, secondaryButton } from "./parts";

// Choosing the target: a slider, a number beside it and the usual starting
// points, with what it comes to in calories as it moves. Used for one
// person's target, a coach's default, and several clients at once.

const { minTargetPercentage: MIN, maxTargetPercentage: MAX } = FOOD_QUALITY_CONFIG;

export interface GoalChange {
  targetPercentage: number;
  enabled: boolean;
  clientCanEdit?: boolean;
}

export function GoalEditor({
  id,
  initialPercentage,
  initialClientCanEdit,
  lockLabel,
  dailyCalorieGoal,
  submitLabel,
  isOn,
  canTurnOff,
  turnOffLabel = "Turn off",
  pending,
  error,
  note,
  onSave,
  onCancel,
}: {
  id: string;
  initialPercentage: number;
  initialClientCanEdit?: boolean;
  /** Set for a coach: the client may change it themselves. */
  lockLabel?: string;
  /** Undefined when it's for more than one person, so there's no one goal. */
  dailyCalorieGoal?: number | null;
  submitLabel: string;
  isOn: boolean;
  canTurnOff?: boolean;
  turnOffLabel?: string;
  pending: boolean;
  error: string | null;
  note?: string;
  onSave: (change: GoalChange) => void;
  onCancel?: () => void;
}) {
  const [text, setText] = useState(String(initialPercentage));
  const [clientCanEdit, setClientCanEdit] = useState(!!initialClientCanEdit);
  const [tried, setTried] = useState(false);
  const parsed = parseTargetPercentage(text);
  const value = parsed.ok ? parsed.value : initialPercentage;
  const preset = TARGET_PRESETS.find((p) => parsed.ok && p.value === parsed.value);
  const unchanged = isOn && parsed.ok && parsed.value === initialPercentage && clientCanEdit === !!initialClientCanEdit;

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (parsed.ok) onSave({ targetPercentage: parsed.value, enabled: true, ...(lockLabel ? { clientCanEdit } : {}) });
      }}
      className="space-y-5"
      noValidate
    >
      <div>
        <div className="flex items-end justify-between gap-4">
          <label htmlFor={`${id}-number`} className="text-sm font-medium text-[var(--gm-text)]">
            Discretionary Calorie Budget
            <span className="mt-0.5 block font-normal text-[var(--gm-text-secondary)]">Most of the calories that can come from discretionary foods</span>
          </label>
          <span className="flex items-center gap-1.5">
            <input
              id={`${id}-number`}
              type="number"
              inputMode="decimal"
              min={MIN}
              max={MAX}
              step="any"
              value={text}
              onChange={(e) => setText(e.target.value)}
              aria-invalid={tried && !parsed.ok}
              className={`${field} !w-20 text-right text-lg font-semibold tabular-nums`}
            />
            <span className="text-[var(--gm-text-secondary)]">%</span>
          </span>
        </div>
        <input
          type="range"
          aria-label="Discretionary Calorie Budget, percent"
          aria-valuetext={`${value}%`}
          min={MIN}
          max={MAX}
          step={1}
          value={value}
          onChange={(e) => setText(e.target.value)}
          className="mt-4 h-6 w-full cursor-pointer accent-[var(--gm-accent)]"
        />
        <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Starting points">
          {TARGET_PRESETS.map((p) => (
            <button key={p.value} type="button" aria-pressed={preset?.value === p.value} onClick={() => setText(String(p.value))} className={chip(preset?.value === p.value)}>
              <span className="tabular-nums">{p.value}%</span> <span className="font-normal">{p.label}</span>
            </button>
          ))}
          {!preset && parsed.ok && <span className={chip(true)}>Custom</span>}
        </div>
      </div>

      {dailyCalorieGoal !== undefined && (
        <p className="rounded-xl bg-[var(--gm-raised)] px-4 py-3 text-sm text-[var(--gm-text-secondary)]" aria-live="polite">
          {planningBudgetText(dailyCalorieGoal, value)}
        </p>
      )}

      {lockLabel && (
        <label className="flex items-start gap-3 text-sm text-[var(--gm-text)]">
          <input type="checkbox" checked={clientCanEdit} onChange={(e) => setClientCanEdit(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[var(--gm-accent)]" />
          {lockLabel}
        </label>
      )}

      {note && <p className="text-sm text-[var(--gm-text-secondary)]">{note}</p>}
      <ErrorText>{tried && !parsed.ok ? parsed.message : error}</ErrorText>

      <div className="flex flex-wrap gap-3">
        <button type="submit" disabled={pending || unchanged} className={primaryAction}>
          {pending ? "Saving…" : submitLabel}
        </button>
        {onCancel && (
          <button type="button" disabled={pending} onClick={onCancel} className={secondaryButton}>
            Cancel
          </button>
        )}
        {canTurnOff && (
          <button type="button" disabled={pending} onClick={() => onSave({ targetPercentage: initialPercentage, enabled: false })} className={`${secondaryButton} sm:ml-auto`}>
            {turnOffLabel}
          </button>
        )}
      </div>
    </form>
  );
}
