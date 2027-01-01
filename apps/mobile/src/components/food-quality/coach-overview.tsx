import { useState } from 'react';
import { Pressable, View, type StyleProp, type ViewStyle } from 'react-native';

import { OVERVIEW_SORTS, STATUS_LABELS, arrangeClients, formatPercentage, type FoodQualityClientRow, type FoodQualityOverview, type OverviewSort } from '@nutriai/dashboard-core';

import { useFoodQualityAction, type FoodQualitySend } from '@/lib/food-quality';

import { GoalEditor } from './goal-editor';
import { Card, CheckBox, PaletteProvider, Quiet, Select, StatusDot, styles, T, usePalette } from './parts';

// Every client's Food Quality, under the coach's client list. Mirrors the
// web's CoachOverview.tsx. The screen loads it with useFoodQualityOverview.

const SORTS = OVERVIEW_SORTS.map((s) => ({ value: s.id, label: s.label }));
const EMPTY: Partial<Record<OverviewSort, string>> = {
  improving: "Nobody's percentage has come down clearly since last week.",
  declining: "Nobody's percentage has gone up clearly since last week.",
  incomplete: "Every tracked client's meals are fully classified this week.",
  to_review: 'No foods are waiting to be reviewed.',
};

type Props = { overview: FoodQualityOverview; send: FoodQualitySend; onChanged: () => void; onOpenClient: (clientId: string) => void };

export function CoachFoodQuality({ overview, style, ...rest }: Omit<Props, 'overview'> & { overview: FoodQualityOverview | null; style?: StyleProp<ViewStyle> }) {
  // Still loading, or not offered for this account.
  if (!overview || overview.clients.length === 0) return null;
  return (
    <PaletteProvider tone="tracking">
      <View style={style}>
        <CoachOverview overview={overview} {...rest} />
      </View>
    </PaletteProvider>
  );
}

function weekText(row: FoodQualityClientRow): string {
  const week = row.sevenDays;
  if (week?.percentage == null) return '–';
  const low = formatPercentage(week.percentage);
  const high = formatPercentage(week.maxPercentage ?? week.percentage);
  return low === high ? low : `${low} to ${high}`;
}

function notesFor(row: FoodQualityClientRow): string {
  return [
    row.enabled && row.targetPercentage != null ? `Target ${formatPercentage(row.targetPercentage)}` : null,
    row.thirtyDays?.percentage != null ? `30 days ${formatPercentage(row.thirtyDays.percentage)}` : null,
    row.trend && row.trend.direction !== 'steady' ? `${row.trend.change > 0 ? 'up' : 'down'} ${Math.abs(row.trend.change)} points on last week` : null,
    row.mealsToReview > 0 ? `${row.mealsToReview} to review` : null,
    row.sharingPaused ? 'sharing paused' : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

function CoachOverview({ overview, send, onChanged, onOpenClient }: Props) {
  const c = usePalette();
  const [sort, setSort] = useState<OverviewSort>('furthest_above');
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [editingDefault, setEditingDefault] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const { run, pending, error } = useFoodQualityAction(send, onChanged);

  const rows = arrangeClients(overview.clients, sort);
  const chosen = overview.clients.filter((r) => selected.includes(r.clientId));
  const replacing = chosen.filter((r) => r.enabled && r.individuallySet);
  const fallback = overview.coachDefault;

  const stopSelecting = () => {
    setSelecting(false);
    setSelected([]);
  };

  return (
    <Card>
      <T variant="title" accessibilityRole="header">
        Food Quality
      </T>
      <T variant="small" tone="secondary" style={{ marginTop: 4 }}>
        Share of calories from discretionary foods, last 7 days.{' '}
        {fallback?.enabled ? `New clients start with a target under ${formatPercentage(fallback.targetPercentage)}.` : 'New clients start without a target.'}
      </T>
      <View style={{ flexDirection: 'row', gap: 20 }}>
        <Quiet
          label="Change default"
          disabled={editingDefault}
          onPress={() => {
            stopSelecting();
            setDone(null);
            setEditingDefault(true);
          }}
        />
        <Quiet
          label={selecting ? 'Cancel' : 'Select clients'}
          onPress={() => {
            setDone(null);
            setEditingDefault(false);
            if (selecting) stopSelecting();
            else setSelecting(true);
          }}
        />
      </View>

      {editingDefault && (
        <View style={{ borderTopWidth: 1, borderTopColor: c.borderStrong, paddingTop: 16, marginBottom: 16 }}>
          <GoalEditor
            initialPercentage={fallback?.targetPercentage ?? 10}
            initialClientCanEdit={fallback?.clientCanEdit}
            lockLabel="Let new clients change their own target"
            submitLabel="Save default"
            isOn={!!fallback?.enabled}
            turnOffLabel={fallback?.enabled ? 'Stop using a default' : undefined}
            pending={pending}
            error={error}
            note="This is only for clients you add from now on. Everyone you already have keeps their target."
            onCancel={() => setEditingDefault(false)}
            onSave={(change) => run('fq-default', { ...change }, () => setEditingDefault(false))}
          />
        </View>
      )}
      {done ? (
        <T variant="small" tone="accentText" accessibilityLiveRegion="polite" style={{ marginBottom: 8 }}>
          {done}
        </T>
      ) : null}

      <Select label="Show" hideLabel options={SORTS} value={sort} onChange={setSort} />
      {rows.length === 0 ? (
        <T variant="small" tone="secondary" style={{ marginTop: 14 }}>
          {EMPTY[sort] ?? 'Add a client to get started.'}
        </T>
      ) : (
        rows.map((row, i) => {
          const picked = selected.includes(row.clientId);
          const status = row.enabled && row.status ? STATUS_LABELS[row.status] : row.targetPercentage == null ? 'Not set up' : 'Off';
          return (
            <Pressable
              key={row.clientId}
              accessibilityRole={selecting ? 'checkbox' : 'button'}
              accessibilityState={selecting ? { checked: picked } : undefined}
              accessibilityLabel={`${row.name}, ${status}, last 7 days ${weekText(row)}. ${notesFor(row)}`}
              onPress={() => (selecting ? setSelected(picked ? selected.filter((id) => id !== row.clientId) : [...selected, row.clientId]) : onOpenClient(row.clientId))}
              style={({ pressed }) => [{ flexDirection: 'row', gap: 12, paddingVertical: 12, marginTop: i === 0 ? 6 : 0, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: c.borderStrong }, pressed && { opacity: 0.7 }]}
            >
              {selecting ? <CheckBox checked={picked} /> : null}
              <View style={{ flex: 1 }}>
                <View style={styles.baseline}>
                  <T bold style={{ flexShrink: 1 }}>
                    {row.name}
                  </T>
                  <T bold>{weekText(row)}</T>
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 2 }}>
                  {row.enabled && row.status ? <StatusDot status={row.status} /> : null}
                  <T variant="small" tone={row.enabled ? 'text' : 'muted'}>
                    {status}
                  </T>
                </View>
                {notesFor(row) ? (
                  <T variant="caption" tone="secondary" style={{ marginTop: 2 }}>
                    {notesFor(row)}
                  </T>
                ) : null}
              </View>
            </Pressable>
          );
        })
      )}

      {selecting && chosen.length > 0 && (
        <View style={{ borderTopWidth: 1, borderTopColor: c.borderStrong, paddingTop: 16, marginTop: 4 }}>
          <GoalEditor
            initialPercentage={fallback?.targetPercentage ?? 10}
            lockLabel="Let these clients change their own target"
            submitLabel={`Apply to ${chosen.length} ${chosen.length === 1 ? 'client' : 'clients'}`}
            isOn={false}
            turnOffLabel={chosen.some((r) => r.enabled) ? 'Turn off for these clients' : undefined}
            pending={pending}
            error={error}
            note={replacing.length > 0 ? `This replaces the target you set individually for ${replacing.map((r) => r.name).join(', ')}. The old one stays in their history.` : undefined}
            onSave={(change) =>
              run('fq-bulk', { clientIds: chosen.map((r) => r.clientId), ...change }, (r) => {
                const failed = Number(r.failed ?? 0);
                setDone(`${Number(r.updated ?? 0)} updated.${failed > 0 ? ` ${failed} couldn't be changed, so please try those again.` : ''}`);
                stopSelecting();
              })
            }
          />
        </View>
      )}
    </Card>
  );
}
