import { useState } from 'react';
import { View } from 'react-native';

import { FOOD_QUALITY_CONFIG, TARGET_PRESETS, parseTargetPercentage, planningBudgetText } from '@nutriai/dashboard-core';

import { Button, Check, Chip, ErrorText, Input, styles, T, usePalette } from './parts';
import { Slider } from './slider';

// Choosing the target. Mirrors the web's GoalEditor.tsx.

const { minTargetPercentage: MIN, maxTargetPercentage: MAX } = FOOD_QUALITY_CONFIG;

export interface GoalChange {
  targetPercentage: number;
  enabled: boolean;
  clientCanEdit?: boolean;
}

export function GoalEditor({
  initialPercentage,
  initialClientCanEdit,
  lockLabel,
  dailyCalorieGoal,
  submitLabel,
  isOn,
  turnOffLabel,
  pending,
  error,
  note,
  onSave,
  onCancel,
}: {
  initialPercentage: number;
  initialClientCanEdit?: boolean;
  /** Set for a coach: the client may change it themselves. */
  lockLabel?: string;
  /** Undefined when it's for more than one person. */
  dailyCalorieGoal?: number | null;
  submitLabel: string;
  isOn: boolean;
  /** Set when it can be turned off from here. */
  turnOffLabel?: string;
  pending: boolean;
  error: string | null;
  note?: string;
  onSave: (change: GoalChange) => void;
  onCancel?: () => void;
}) {
  const c = usePalette();
  const [text, setText] = useState(String(initialPercentage));
  const [clientCanEdit, setClientCanEdit] = useState(!!initialClientCanEdit);
  const [tried, setTried] = useState(false);
  const parsed = parseTargetPercentage(text.replace(',', '.'));
  const value = parsed.ok ? parsed.value : initialPercentage;
  const preset = TARGET_PRESETS.find((p) => parsed.ok && p.value === parsed.value);
  const unchanged = isOn && parsed.ok && parsed.value === initialPercentage && clientCanEdit === !!initialClientCanEdit;

  return (
    <View style={{ gap: 16 }}>
      <View>
        <View style={styles.row}>
          <View style={{ flex: 1 }}>
            <T variant="small" bold>
              Discretionary Calorie Budget
            </T>
            <T variant="small" tone="secondary">
              Most of the calories that can come from discretionary foods
            </T>
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Input
              label="Discretionary Calorie Budget, percent"
              hideLabel
              keyboardType="decimal-pad"
              maxLength={5}
              selectTextOnFocus
              value={text}
              onChangeText={setText}
              style={{ width: 76, textAlign: 'right', fontSize: 18, fontWeight: '600' }}
            />
            <T tone="secondary">%</T>
          </View>
        </View>
        <View style={{ marginTop: 8 }}>
          <Slider label="Discretionary Calorie Budget" value={value} min={MIN} max={MAX} onChange={(v) => setText(String(v))} />
        </View>
        <View style={[styles.wrap, { marginTop: 8 }]} accessibilityRole="radiogroup" accessibilityLabel="Starting points">
          {TARGET_PRESETS.map((p) => (
            <Chip key={p.value} role="radio" label={`${p.value}% ${p.label}`} selected={preset?.value === p.value} onPress={() => setText(String(p.value))} />
          ))}
          {!preset && parsed.ok ? <Chip role="radio" label="Custom" selected onPress={() => {}} /> : null}
        </View>
      </View>

      {dailyCalorieGoal !== undefined && (
        <View style={{ backgroundColor: c.raised, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 10 }}>
          <T variant="small" tone="secondary" accessibilityLiveRegion="polite">
            {planningBudgetText(dailyCalorieGoal, value)}
          </T>
        </View>
      )}
      {lockLabel ? <Check checked={clientCanEdit} onChange={setClientCanEdit} label={lockLabel} /> : null}
      {note ? (
        <T variant="small" tone="secondary">
          {note}
        </T>
      ) : null}
      <ErrorText>{tried && !parsed.ok ? parsed.message : error}</ErrorText>

      <View style={styles.wrap}>
        <Button
          label={pending ? 'Saving…' : submitLabel}
          disabled={pending || unchanged}
          onPress={() => {
            setTried(true);
            if (parsed.ok) onSave({ targetPercentage: parsed.value, enabled: true, ...(lockLabel ? { clientCanEdit } : {}) });
          }}
        />
        {onCancel ? <Button kind="secondary" label="Cancel" disabled={pending} onPress={onCancel} /> : null}
        {turnOffLabel ? <Button kind="secondary" label={turnOffLabel} disabled={pending} onPress={() => onSave({ targetPercentage: initialPercentage, enabled: false })} /> : null}
      </View>
    </View>
  );
}
