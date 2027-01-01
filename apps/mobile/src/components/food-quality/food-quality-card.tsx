import { useState } from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';

import { WHAT_COUNTS_TEXT, coverageText, formatPercentage, percentageRange, statusLine, type FoodQualityView } from '@nutriai/dashboard-core';

import { useFoodQualityAction, type FoodQualitySend } from '@/lib/food-quality';

import { FoodQualityDetail } from './food-quality-detail';
import { GoalEditor } from './goal-editor';
import { Button, Card, kcal, PaletteProvider, Quiet, StatusPill, styles, T, TargetBar, usePalette } from './parts';

// Food Quality on a person's screen: the card, its detail view, and turning
// it on. Mirrors the web's FoodQualitySection.tsx. The screen loads it with
// useFoodQuality and passes the result here.

type Props = { view: FoodQualityView; send: FoodQualitySend; onChanged: () => void };

export function FoodQualityCard({
  view,
  send,
  onChanged,
  tone,
  style,
}: Omit<Props, 'view'> & { view: FoodQualityView | null; tone: 'guidance' | 'tracking'; style?: StyleProp<ViewStyle> }) {
  // Still loading, or not offered for this person.
  if (!view) return null;
  const on = view.state === 'on' && view.data;
  // Nothing to offer someone who can't switch it on.
  if (!on && !view.permissions.enable) return null;
  return (
    <PaletteProvider tone={tone}>
      <View style={style}>{on ? <WeekCard view={view} send={send} onChanged={onChanged} /> : <SetUpCard view={view} send={send} onChanged={onChanged} />}</View>
    </PaletteProvider>
  );
}

function SetUpCard({ view, send, onChanged }: Props) {
  const c = usePalette();
  const [open, setOpen] = useState(false);
  const { run, pending, error } = useFoodQualityAction(send, onChanged);
  const { permissions, goal, name } = view;
  return (
    <Card>
      <T variant="title" accessibilityRole="header">
        Food Quality
      </T>
      <T variant="small" tone="secondary" style={{ marginTop: 6 }}>
        See what share of {name ? `${name}'s` : 'your'} calories comes from discretionary foods, against a target {name ? 'you choose together' : 'you choose'}. {WHAT_COUNTS_TEXT}
      </T>
      {open ? (
        <View style={{ borderTopWidth: 1, borderTopColor: c.borderStrong, marginTop: 16, paddingTop: 16 }}>
          <GoalEditor
            initialPercentage={goal?.targetPercentage ?? 10}
            initialClientCanEdit={goal?.clientCanEdit}
            lockLabel={permissions.lock ? `Let ${name ?? 'them'} change this target` : undefined}
            dailyCalorieGoal={view.dailyCalorieGoal}
            submitLabel="Turn on Food Quality"
            isOn={false}
            pending={pending}
            error={error}
            onCancel={() => setOpen(false)}
            onSave={(change) => run('fq-goal', { ...change }, () => setOpen(false))}
          />
        </View>
      ) : (
        <View style={{ marginTop: 14, alignSelf: 'flex-start' }}>
          <Button label={goal ? 'Turn it back on' : 'Set a target'} accessibilityLabel={goal ? 'Turn Food Quality back on' : 'Set a Food Quality target'} onPress={() => setOpen(true)} />
        </View>
      )}
    </Card>
  );
}

function WeekCard({ view, send, onChanged }: Props) {
  const [open, setOpen] = useState(false);
  const { sevenDays: week, insights } = view.data!;
  const coverage = coverageText(week);
  return (
    <Card>
      <View style={styles.baseline}>
        <T variant="title" accessibilityRole="header">
          Food Quality
        </T>
        <T variant="small" tone="secondary">
          Last 7 days
        </T>
      </View>
      <T variant="display" style={{ marginTop: 12 }}>
        {percentageRange(week) ?? '–'}
      </T>
      <T tone="secondary">discretionary calories</T>
      {week.targetPercentage != null && (
        <T variant="small" tone="secondary" style={{ marginTop: 2 }}>
          Target: Stay under {formatPercentage(week.targetPercentage)}
        </T>
      )}
      <View style={{ marginTop: 12 }}>
        <StatusPill status={week.status} />
      </View>
      <View style={{ marginTop: 12 }}>
        <TargetBar period={week} />
      </View>
      <T variant="small" tone="secondary" style={{ marginTop: 12 }}>
        <T variant="small" bold>
          {kcal(week.discretionaryKcal)}
        </T>{' '}
        discretionary of{' '}
        <T variant="small" bold>
          {kcal(week.totalKcal)}
        </T>{' '}
        in total
      </T>
      <T style={{ marginTop: 10 }}>{insights[0]?.text ?? statusLine(week, view)}</T>
      {coverage ? (
        <T variant="caption" tone="muted" style={{ marginTop: 6 }}>
          {coverage}
        </T>
      ) : null}
      <View style={{ marginTop: 4 }}>
        <Quiet label="View breakdown" arrow onPress={() => setOpen(true)} />
      </View>
      {open ? <FoodQualityDetail view={view} send={send} onChanged={onChanged} onClose={() => setOpen(false)} /> : null}
    </Card>
  );
}
