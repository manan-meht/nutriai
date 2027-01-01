import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { addDays } from '@nutriai/dashboard-core';

import { GM_TAP } from '@/constants/guidance-theme';
import { formatDay } from '@/lib/guidance-format';

import { Button, Chevron, styles as ui, T, usePalette } from './parts';

// Choosing the first and last day of a range: tap one, then the other.
// Drawn here because the app has no date picker, and adding one would need
// a store release. Dates are plain YYYY-MM-DD in the person's own timezone.

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
const shiftMonth = (month: string, by: number) => {
  const [y, m] = month.split('-').map(Number);
  const at = y * 12 + (m - 1) + by;
  return `${Math.floor(at / 12)}-${String((at % 12) + 1).padStart(2, '0')}`;
};

export function RangeCalendar({ today, pending, onChoose }: { today: string; pending: boolean; onChoose: (range: { from: string; to: string }) => void }) {
  const c = usePalette();
  const [month, setMonth] = useState(today.slice(0, 7));
  const [from, setFrom] = useState<string | null>(null);
  const [to, setTo] = useState<string | null>(null);

  const first = `${month}-01`;
  const length = Number(addDays(`${shiftMonth(month, 1)}-01`, -1).slice(8));
  // Monday first.
  const lead = (new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7;
  const cells: Array<string | null> = [...Array<null>(lead).fill(null), ...Array.from({ length }, (_, i) => addDays(first, i))];
  while (cells.length % 7) cells.push(null);
  const [year, monthNumber] = month.split('-').map(Number);
  const isThisMonth = month === today.slice(0, 7);

  const pick = (day: string) => {
    if (!from || to || day < from) {
      setFrom(day);
      setTo(null);
    } else setTo(day);
  };

  return (
    <View>
      <View style={ui.row}>
        <Arrow label="Previous month" direction="left" onPress={() => setMonth(shiftMonth(month, -1))} />
        <T bold accessibilityLiveRegion="polite">
          {MONTHS[monthNumber - 1]} {year}
        </T>
        <Arrow label="Next month" direction="right" disabled={isThisMonth} onPress={() => setMonth(shiftMonth(month, 1))} />
      </View>
      <View style={styles.week} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        {WEEKDAYS.map((d, i) => (
          <T key={i} variant="caption" tone="muted" style={styles.weekday}>
            {d}
          </T>
        ))}
      </View>
      {Array.from({ length: cells.length / 7 }, (_, w) => (
        <View key={w} style={styles.week}>
          {cells.slice(w * 7, w * 7 + 7).map((day, i) => {
            if (!day) return <View key={i} style={styles.cell} />;
            const future = day > today;
            const end = day === from || day === to;
            const inside = !!from && !!to && day > from && day < to;
            return (
              <Pressable
                key={i}
                accessibilityRole="button"
                accessibilityLabel={formatDay(day)}
                accessibilityState={{ selected: end || inside, disabled: future }}
                disabled={future}
                onPress={() => pick(day)}
                style={styles.cell}
              >
                <View style={[styles.day, inside && { backgroundColor: c.accentSoft }, end && { backgroundColor: c.accent }]}>
                  <T variant="small" bold={end} tone={end ? 'onAccent' : future ? 'muted' : 'text'} style={future && { opacity: 0.5 }}>
                    {Number(day.slice(8))}
                  </T>
                </View>
              </Pressable>
            );
          })}
        </View>
      ))}
      <T variant="small" tone="secondary" style={{ marginVertical: 12 }}>
        {!from ? 'Tap the first day, then the last.' : !to ? `From ${formatDay(from)}. Now tap the last day.` : `${formatDay(from)} to ${formatDay(to)}`}
      </T>
      <Button label={pending ? 'Adding up…' : 'Show these days'} disabled={pending || !from || !to} onPress={() => from && to && onChoose({ from, to })} />
    </View>
  );
}

function Arrow({ label, direction, disabled, onPress }: { label: string; direction: 'left' | 'right'; disabled?: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !!disabled }} disabled={disabled} onPress={onPress} style={[styles.arrow, disabled && { opacity: 0.3 }]}>
      <View style={direction === 'left' && { transform: [{ rotate: '180deg' }] }}>
        <Chevron direction="right" />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  arrow: { width: GM_TAP, height: GM_TAP, alignItems: 'center', justifyContent: 'center' },
  week: { flexDirection: 'row' },
  weekday: { flex: 1, textAlign: 'center', marginBottom: 2 },
  cell: { flex: 1, height: GM_TAP, alignItems: 'center', justifyContent: 'center' },
  day: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
});
