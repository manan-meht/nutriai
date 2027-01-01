import { createContext, useContext, useState, type ReactNode } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type StyleProp, type TextInputProps, type TextProps, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { STATUS_LABELS, formatPercentage, statusTone, targetBar, type FoodQualityPeriod, type FoodQualityStatus } from '@nutriai/dashboard-core';

import { GM, GM_TAP } from '@/constants/guidance-theme';
import { useColorScheme } from '@/hooks/use-color-scheme';

import { Chevron as GuidanceChevron } from '../guidance/ui';

// Shared pieces of the Food Quality screens. They take their colours from a
// palette, so one set of screens sits in Guidance (always dark) and on the
// Tracking screens (which follow the system). The phone's counterpart of
// the web's components/food-quality/parts.tsx.

export interface Palette {
  page: string;
  card: string;
  raised: string;
  track: string;
  border: string;
  borderStrong: string;
  text: string;
  secondary: string;
  muted: string;
  accent: string;
  accentText: string;
  accentSoft: string;
  onAccent: string;
  over: string;
  error: string;
  dark: boolean;
}

const GUIDANCE: Palette = {
  page: GM.page, card: GM.card, raised: GM.raised, track: GM.track, border: GM.border, borderStrong: GM.borderStrong,
  text: GM.text, secondary: GM.textSecondary, muted: GM.textMuted,
  accent: GM.accent, accentText: GM.accentText, accentSoft: GM.accentSoft, onAccent: GM.onAccent,
  over: GM.over, error: GM.errorText, dark: true,
};
// The app's own theme (constants/theme.ts), with the steps it doesn't have.
const TRACKING_LIGHT: Palette = {
  page: '#FFFFFF', card: '#F0F0F3', raised: '#FFFFFF', track: '#DDDAE8', border: '#E0E1E6', borderStrong: '#C9CAD1',
  text: '#000000', secondary: '#60646C', muted: '#6B6F77',
  accent: '#5715CE', accentText: '#5715CE', accentSoft: 'rgba(87, 21, 206, 0.1)', onAccent: '#FFFFFF',
  over: '#B7791F', error: '#9B4A44', dark: false,
};
const TRACKING_DARK: Palette = {
  page: '#000000', card: '#212225', raised: '#2E3135', track: '#3A3D43', border: '#33363B', borderStrong: '#4A4E55',
  text: '#FFFFFF', secondary: '#B0B4BA', muted: '#9BA0A8',
  accent: '#B794F6', accentText: '#C9B0FA', accentSoft: 'rgba(183, 148, 246, 0.16)', onAccent: '#1C1530',
  over: '#F5B544', error: '#FCA5A5', dark: true,
};

const PaletteContext = createContext<Palette>(GUIDANCE);
export const usePalette = () => useContext(PaletteContext);

export function PaletteProvider({ tone, children }: { tone: 'guidance' | 'tracking'; children: ReactNode }) {
  const scheme = useColorScheme();
  return <PaletteContext.Provider value={tone === 'guidance' ? GUIDANCE : scheme === 'dark' ? TRACKING_DARK : TRACKING_LIGHT}>{children}</PaletteContext.Provider>;
}

const VARIANTS = StyleSheet.create({
  display: { fontSize: 32, lineHeight: 38, fontWeight: '700', letterSpacing: -0.5 },
  title: { fontSize: 20, lineHeight: 26, fontWeight: '700', letterSpacing: -0.2 },
  heading: { fontSize: 17, lineHeight: 23, fontWeight: '700' },
  body: { fontSize: 16, lineHeight: 23 },
  small: { fontSize: 14, lineHeight: 20 },
  caption: { fontSize: 12, lineHeight: 17 },
});

export function T({
  variant = 'body',
  tone = 'text',
  bold,
  style,
  ...rest
}: TextProps & { variant?: keyof typeof VARIANTS; tone?: 'text' | 'secondary' | 'muted' | 'accentText' | 'error' | 'onAccent'; bold?: boolean }) {
  const c = usePalette();
  return <Text style={[VARIANTS[variant], { color: c[tone] }, bold && { fontWeight: '600' }, style]} {...rest} />;
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const c = usePalette();
  return <View style={[styles.card, { backgroundColor: c.card, borderColor: c.border }, style]}>{children}</View>;
}

export function Button({ label, onPress, disabled, kind = 'primary', accessibilityLabel }: { label: string; onPress: () => void; disabled?: boolean; kind?: 'primary' | 'secondary'; accessibilityLabel?: string }) {
  const c = usePalette();
  const primary = kind === 'primary';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.button, primary ? { backgroundColor: c.accent } : { borderWidth: 1, borderColor: c.borderStrong }, (disabled || pressed) && { opacity: disabled ? 0.5 : 0.85 }]}
    >
      <Text style={[styles.buttonText, { color: primary ? c.onAccent : c.text }]}>{label}</Text>
    </Pressable>
  );
}

export function Quiet({ label, onPress, disabled, expanded, accessibilityLabel, arrow }: { label: string; onPress: () => void; disabled?: boolean; expanded?: boolean; accessibilityLabel?: string; arrow?: boolean }) {
  const c = usePalette();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: !!disabled, expanded }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => [styles.quiet, (pressed || disabled) && { opacity: 0.6 }]}
    >
      <Text style={[styles.buttonText, { color: c.accentText }]}>
        {label}
        {arrow ? ' →' : ''}
      </Text>
    </Pressable>
  );
}

export function Chip({ label, selected, onPress, disabled, role = 'button' }: { label: string; selected?: boolean; onPress: () => void; disabled?: boolean; role?: 'button' | 'radio' }) {
  const c = usePalette();
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityLabel={label}
      accessibilityState={role === 'radio' ? { checked: !!selected, disabled: !!disabled } : { selected: !!selected, disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.chip, { borderColor: selected ? c.accent : c.borderStrong, backgroundColor: selected ? c.accentSoft : 'transparent' }, (pressed || disabled) && { opacity: 0.6 }]}
    >
      <Text style={[styles.chipText, { color: selected ? c.accentText : c.secondary }]}>{label}</Text>
    </Pressable>
  );
}

export function Check({ checked, onChange, label, hint }: { checked: boolean; onChange: (next: boolean) => void; label: string; hint?: string }) {
  const c = usePalette();
  return (
    <Pressable accessibilityRole="checkbox" accessibilityLabel={label} accessibilityHint={hint} accessibilityState={{ checked }} onPress={() => onChange(!checked)} style={styles.check}>
      <CheckBox checked={checked} />
      <View style={{ flex: 1 }}>
        <Text style={[VARIANTS.small, { color: c.text }]}>{label}</Text>
        {hint ? <Text style={[VARIANTS.small, { color: c.secondary }]}>{hint}</Text> : null}
      </View>
    </Pressable>
  );
}

export function CheckBox({ checked }: { checked: boolean }) {
  const c = usePalette();
  return (
    <View style={[styles.box, { borderColor: checked ? c.accent : c.borderStrong, backgroundColor: checked ? c.accent : 'transparent' }]}>
      {checked ? <Text style={{ color: c.onAccent, fontSize: 14, lineHeight: 18, fontWeight: '700' }}>✓</Text> : null}
    </View>
  );
}

export function Input({ label, hideLabel, style, ...input }: TextInputProps & { label: string; hideLabel?: boolean }) {
  const c = usePalette();
  return (
    <View>
      {hideLabel ? null : (
        <T variant="small" tone="secondary" style={{ marginBottom: 6 }}>
          {label}
        </T>
      )}
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={c.muted}
        selectionColor={c.accent}
        keyboardAppearance={c.dark ? 'dark' : 'light'}
        style={[styles.input, { borderColor: c.borderStrong, backgroundColor: c.raised, color: c.text }, style]}
        {...input}
      />
    </View>
  );
}

/** One of many, from a sheet. */
export function Select<V extends string>({ label, options, value, onChange, hideLabel }: { label: string; options: ReadonlyArray<{ value: V; label: string }>; value: V | ''; onChange: (v: V) => void; hideLabel?: boolean }) {
  const c = usePalette();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState(false);
  const current = options.find((o) => o.value === value)?.label ?? 'Choose one';
  return (
    <View>
      {hideLabel ? null : (
        <T variant="small" tone="secondary" style={{ marginBottom: 6 }}>
          {label}
        </T>
      )}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${current}`}
        accessibilityHint="Opens the list of choices"
        onPress={() => setOpen(true)}
        style={[styles.input, styles.row, { borderColor: c.borderStrong, backgroundColor: c.raised }]}
      >
        <T variant="small" tone={value ? 'text' : 'muted'} style={{ flexShrink: 1 }}>
          {current}
        </T>
        <Chevron direction="down" />
      </Pressable>
      <Modal visible={open} transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={() => setOpen(false)}>
        <View style={styles.backdrop}>
          <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel="Close" onPress={() => setOpen(false)} />
          <View style={[styles.sheet, { backgroundColor: c.card, borderColor: c.borderStrong, paddingBottom: Math.max(24, insets.bottom + 12) }]} accessibilityViewIsModal>
            <T variant="heading" style={{ marginBottom: 8 }}>
              {label}
            </T>
            <ScrollView style={{ maxHeight: 420 }}>
              {options.map((o) => (
                <Pressable
                  key={o.value}
                  accessibilityRole="radio"
                  accessibilityLabel={o.label}
                  accessibilityState={{ checked: o.value === value }}
                  onPress={() => {
                    onChange(o.value);
                    setOpen(false);
                  }}
                  style={[styles.option, o.value === value && { backgroundColor: c.accentSoft }]}
                >
                  <T bold={o.value === value} tone={o.value === value ? 'text' : 'secondary'}>
                    {o.label}
                  </T>
                </Pressable>
              ))}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}

export function Chevron({ direction }: { direction: 'up' | 'down' | 'right' }) {
  return <GuidanceChevron direction={direction} color={usePalette().muted} size={18} />;
}

export function ErrorText({ children }: { children: string | null }) {
  if (!children) return null;
  return (
    <T variant="small" tone="error" accessibilityRole="alert" accessibilityLiveRegion="polite">
      {children}
    </T>
  );
}

export const kcal = (n: number) => `${Math.round(n).toLocaleString('en-US')} kcal`;

export function StatusDot({ status }: { status: FoodQualityStatus }) {
  const c = usePalette();
  return <View style={[styles.dot, { backgroundColor: { good: c.accent, attention: c.over, neutral: c.muted }[statusTone(status)] }]} />;
}

/** The status in words. The dot repeats it and never carries it alone. */
export function StatusPill({ status }: { status: FoodQualityStatus }) {
  const c = usePalette();
  return (
    <View style={[styles.pill, { borderColor: c.borderStrong }]}>
      <StatusDot status={status} />
      <T variant="small" bold>
        {STATUS_LABELS[status]}
      </T>
    </View>
  );
}

export function TargetBar({ period }: { period: FoodQualityPeriod }) {
  const c = usePalette();
  const bar = targetBar(period);
  const label =
    period.percentage == null
      ? 'No meals to show yet'
      : `${formatPercentage(period.percentage)} discretionary calories${period.targetPercentage == null ? '' : `, target under ${formatPercentage(period.targetPercentage)}`}. The bar runs from 0% to ${bar.scale}%.`;
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={label}>
      <View style={styles.barWrap}>
        <View style={[styles.bar, { backgroundColor: c.track }]}>
          {bar.within > 0 && <View style={{ width: `${bar.within}%`, backgroundColor: c.accent }} />}
          {bar.beyond > 0 && <View style={{ width: `${bar.beyond}%`, backgroundColor: c.over, borderLeftWidth: 2, borderLeftColor: c.card }} />}
          {bar.unsettled > 0 && <View style={{ width: `${bar.unsettled}%`, backgroundColor: c.accent, opacity: 0.3 }} />}
        </View>
        {bar.target != null && <View style={[styles.marker, { left: `${bar.target}%`, backgroundColor: c.text, borderColor: c.card }]} />}
      </View>
      <View style={styles.barLabels}>
        <T variant="caption" tone="muted">
          0%
        </T>
        {bar.target != null && (
          // A fixed-width box centred on the marker.
          <View style={[styles.targetLabel, { left: `${bar.target}%` }]}>
            <T variant="caption" tone="secondary" bold numberOfLines={1}>
              Target {formatPercentage(period.targetPercentage!)}
            </T>
          </View>
        )}
        <T variant="caption" tone="muted">
          {bar.scale}%
        </T>
      </View>
      {bar.unsettled > 0 && (
        <T variant="caption" tone="muted" style={{ marginTop: 4 }}>
          The lighter part is food that might count and isn&apos;t settled yet.
        </T>
      )}
    </View>
  );
}

export const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 18, padding: 20 },
  button: { minHeight: GM_TAP, paddingHorizontal: 18, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  buttonText: { fontSize: 15, fontWeight: '600' },
  quiet: { minHeight: GM_TAP, justifyContent: 'center', alignSelf: 'flex-start' },
  chip: { minHeight: 40, paddingHorizontal: 14, borderRadius: 999, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  chipText: { fontSize: 14, fontWeight: '600' },
  check: { flexDirection: 'row', gap: 12, minHeight: GM_TAP, alignItems: 'flex-start', paddingVertical: 8 },
  box: { width: 22, height: 22, borderRadius: 6, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  input: { minHeight: GM_TAP + 2, borderRadius: 12, borderWidth: 1, paddingHorizontal: 14, paddingVertical: 10, fontSize: 15 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  baseline: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 12 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end' },
  sheet: { borderTopLeftRadius: 20, borderTopRightRadius: 20, borderWidth: 1, padding: 20 },
  option: { minHeight: GM_TAP + 4, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 10 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start', borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 5 },
  barWrap: { height: 22, justifyContent: 'center' },
  bar: { height: 12, borderRadius: 999, overflow: 'hidden', flexDirection: 'row' },
  marker: { position: 'absolute', top: 0, bottom: 0, width: 6, marginLeft: -3, borderRadius: 3, borderWidth: 2, borderTopWidth: 0, borderBottomWidth: 0 },
  barLabels: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 2 },
  targetLabel: { position: 'absolute', width: 120, marginLeft: -60, alignItems: 'center' },
});
