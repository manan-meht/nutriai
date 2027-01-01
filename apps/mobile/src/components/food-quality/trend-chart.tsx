import { useState } from 'react';
import { StyleSheet, View, type GestureResponderEvent } from 'react-native';
import Svg, { Circle, Line, Polyline, Rect } from 'react-native-svg';

import { chartMax, formatPercentage, type FoodQualityTrendPoint } from '@nutriai/dashboard-core';

import { dayOfMonth, formatDay, weekdayShort } from '@/lib/guidance-format';

import { Quiet, styles as ui, T, usePalette } from './parts';

// Each day as a column, the rolling seven days as a line, the target dashed.
// Mirrors the web's TrendChart.tsx: a day with nothing logged has no column,
// and a logged day at zero has a sliver.

const HEIGHT = 168;
const AXIS = 34;

export function TrendChart({ points }: { points: FoodQualityTrendPoint[] }) {
  const c = usePalette();
  const [width, setWidth] = useState(0);
  const [picked, setPicked] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const n = points.length;
  const max = chartMax(points);
  const latest = points.reduce((last, p, i) => (p.percentage != null ? i : last), -1);
  if (latest < 0) {
    return (
      <T variant="small" tone="secondary">
        No meals logged in these days.
      </T>
    );
  }
  const shown = picked != null && picked < n ? picked : latest;
  const day = points[shown];
  const target = points[n - 1].target;
  const slot = width / n;
  const x = (i: number) => (i + 0.5) * slot;
  const y = (v: number) => HEIGHT - (Math.min(v, max) / max) * HEIGHT;
  const column = Math.max(2, Math.min(20, slot - 2));

  // The rolling line, broken where there's nothing to average.
  const lines: string[][] = [[]];
  points.forEach((p, i) => {
    if (p.rolling == null) lines.push([]);
    else lines[lines.length - 1].push(`${x(i)},${y(p.rolling)}`);
  });
  // The target in steps, so a day is only ever held to its own.
  const steps: Array<{ from: number; to: number; target: number }> = [];
  points.forEach((p, i) => {
    if (p.target == null) return;
    const last = steps[steps.length - 1];
    if (last && last.to === i && last.target === p.target) last.to = i + 1;
    else steps.push({ from: i, to: i + 1, target: p.target });
  });

  const pick = (e: GestureResponderEvent) => {
    const at = Math.floor((e.nativeEvent.locationX / Math.max(1, width)) * n);
    setPicked(Math.max(0, Math.min(n - 1, at)));
  };
  const move = (by: number) => setPicked(Math.max(0, Math.min(n - 1, shown + by)));
  const reading = `${day.percentage == null ? 'Nothing logged' : formatPercentage(day.percentage)} on ${formatDay(day.date)}${day.rolling == null ? '' : `, ${formatPercentage(day.rolling)} over the 7 days to then`}${day.target == null ? '' : `, target ${formatPercentage(day.target)}`}`;
  const every = n <= 7 ? 1 : Math.ceil(n / 6);

  return (
    <View>
      <T variant="small" tone="secondary" style={{ minHeight: 40 }}>
        <T variant="small" bold>
          {day.percentage == null ? 'Nothing logged' : formatPercentage(day.percentage)}
        </T>{' '}
        on {formatDay(day.date)}
        {day.rolling != null && (
          <>
            {' · '}
            <T variant="small" bold>
              {formatPercentage(day.rolling)}
            </T>{' '}
            over the 7 days to then
          </>
        )}
        {day.target != null && ` · target ${formatPercentage(day.target)}`}
      </T>

      <View style={{ flexDirection: 'row', marginTop: 12 }}>
        <View style={styles.axis}>
          {[max, max / 2, 0].map((v, i) => (
            <T key={v} variant="caption" tone="muted" style={[styles.tick, { top: (HEIGHT / 2) * i - 8 }]}>
              {v}%
            </T>
          ))}
        </View>
        <View style={{ flex: 1 }}>
          <View
            accessible
            accessibilityRole="adjustable"
            accessibilityLabel={`Discretionary percentage by day, ${n} days`}
            accessibilityValue={{ text: reading }}
            accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
            onAccessibilityAction={(e) => move(e.nativeEvent.actionName === 'increment' ? 1 : -1)}
            onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
            onStartShouldSetResponder={() => true}
            onResponderGrant={pick}
            onResponderMove={pick}
            style={{ height: HEIGHT }}
          >
            {width > 0 && (
              <Svg width={width} height={HEIGHT} style={{ overflow: 'visible' }} pointerEvents="none">
                {[0, HEIGHT / 2, HEIGHT].map((at) => (
                  <Line key={at} x1={0} x2={width} y1={at} y2={at} stroke={at === HEIGHT ? c.borderStrong : c.border} strokeWidth={1} />
                ))}
                {picked != null && <Line x1={x(shown)} x2={x(shown)} y1={0} y2={HEIGHT} stroke={c.borderStrong} strokeWidth={1} />}
                {points.map((p, i) => {
                  if (p.percentage == null) return null;
                  const height = Math.max(2, HEIGHT - y(p.percentage));
                  return <Rect key={p.date} x={x(i) - column / 2} y={HEIGHT - height} width={column} height={height} rx={Math.min(4, column / 2, height / 2)} fill={c.accent} opacity={i === picked ? 0.6 : 0.35} />;
                })}
                {steps.map((s) => (
                  <Line key={s.from} x1={s.from * slot} x2={s.to * slot} y1={y(s.target)} y2={y(s.target)} stroke={c.secondary} strokeWidth={1.5} strokeDasharray="6 4" />
                ))}
                {lines.filter((l) => l.length > 1).map((l) => (
                  <Polyline key={l[0]} points={l.join(' ')} fill="none" stroke={c.accent} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
                ))}
                {day.rolling != null && <Circle cx={x(shown)} cy={y(day.rolling)} r={5} fill={c.accent} stroke={c.card} strokeWidth={2} />}
              </Svg>
            )}
          </View>
          <View style={styles.dates}>
            {width > 0 &&
              points.map((p, i) =>
                (n - 1 - i) % every === 0 ? (
                  <T key={p.date} variant="caption" tone="muted" style={[styles.date, { left: x(i) - 20 }]}>
                    {n <= 7 ? weekdayShort(p.date) : dayOfMonth(p.date)}
                  </T>
                ) : null
              )}
          </View>
        </View>
      </View>

      <View style={styles.legend}>
        <View style={styles.key}>
          <View style={{ width: 10, height: 12, borderTopLeftRadius: 2, borderTopRightRadius: 2, backgroundColor: c.accent, opacity: 0.35 }} />
          <T variant="caption" tone="secondary">
            Each day
          </T>
        </View>
        <View style={styles.key}>
          <View style={{ width: 20, height: 2, backgroundColor: c.accent }} />
          <T variant="caption" tone="secondary">
            7-day average
          </T>
        </View>
        {target != null && (
          <View style={styles.key}>
            <Svg width={20} height={2}>
              <Line x1={0} x2={20} y1={1} y2={1} stroke={c.secondary} strokeWidth={2} strokeDasharray="5 3" />
            </Svg>
            <T variant="caption" tone="secondary">
              Target {formatPercentage(target)}
            </T>
          </View>
        )}
      </View>

      <Quiet label={table ? 'Hide the numbers' : 'See the numbers'} expanded={table} onPress={() => setTable(!table)} />
      {table &&
        [...points].reverse().map((p) => (
          <View key={p.date} style={[ui.baseline, { borderTopWidth: 1, borderTopColor: c.border, paddingVertical: 8 }]}>
            <T variant="small">{formatDay(p.date)}</T>
            <T variant="small" tone="secondary" style={{ flexShrink: 1, textAlign: 'right' }}>
              {p.percentage == null ? 'Not logged' : `${formatPercentage(p.percentage)}${p.incomplete ? ' or more' : ''}`}
              {p.rolling == null ? '' : ` · 7 days ${formatPercentage(p.rolling)}`}
            </T>
          </View>
        ))}
    </View>
  );
}

const styles = StyleSheet.create({
  axis: { width: AXIS, height: HEIGHT },
  tick: { position: 'absolute', right: 8 },
  dates: { height: 18, marginTop: 6 },
  date: { position: 'absolute', width: 40, textAlign: 'center' },
  legend: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 18, rowGap: 6, marginTop: 12 },
  key: { flexDirection: 'row', alignItems: 'center', gap: 8 },
});
