import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';

import { GM_TAP } from '@/constants/guidance-theme';

import { usePalette } from './parts';

const KNOB = 26;

/** A whole-number slider, drawn here so it needs no new native module (that
 * would need a store release, not an update). Screen readers get the
 * platform's adjustable control. */
export function Slider({ value, min, max, onChange, label }: { value: number; min: number; max: number; onChange: (v: number) => void; label: string }) {
  const c = usePalette();
  const [width, setWidth] = useState(1);
  const [active, setActive] = useState(false);
  const clamp = (v: number) => Math.max(min, Math.min(max, v));
  const share = (clamp(value) - min) / (max - min);
  const moveTo = (x: number) => onChange(clamp(Math.round(min + ((x - KNOB / 2) / Math.max(1, width - KNOB)) * (max - min))));

  // Sideways moves the knob and holds the page still; up or down scrolls the
  // page and leaves the value alone, even when it starts on the slider.
  const pan = Gesture.Pan()
    .runOnJS(true)
    .activeOffsetX([-4, 4])
    .failOffsetY([-10, 10])
    .onStart((e) => {
      setActive(true);
      moveTo(e.x);
    })
    .onUpdate((e) => moveTo(e.x))
    .onFinalize(() => setActive(false));
  const tap = Gesture.Tap()
    .runOnJS(true)
    .onEnd((e) => moveTo(e.x));

  return (
    // Its own root: inside a Modal the app's doesn't reach.
    <GestureHandlerRootView style={styles.hit}>
      <GestureDetector gesture={Gesture.Race(pan, tap)}>
        <View
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={label}
          accessibilityValue={{ min, max, now: value, text: `${value}%` }}
          accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
          onAccessibilityAction={(e) => onChange(clamp(Math.round(value) + (e.nativeEvent.actionName === 'increment' ? 1 : -1)))}
          onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
          style={[styles.hit, { justifyContent: 'center' }]}
        >
          <View pointerEvents="none" style={[styles.track, { backgroundColor: c.track }]}>
            <View style={{ width: `${share * 100}%`, backgroundColor: c.accent }} />
          </View>
          <View pointerEvents="none" style={styles.rail}>
            <View style={[styles.knob, { left: `${share * 100}%`, backgroundColor: c.accent, borderColor: c.card, transform: [{ scale: active ? 1.15 : 1 }] }]} />
          </View>
        </View>
      </GestureDetector>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  hit: { height: GM_TAP },
  track: { height: 6, borderRadius: 3, overflow: 'hidden', flexDirection: 'row' },
  rail: { position: 'absolute', left: 0, right: KNOB, top: (GM_TAP - KNOB) / 2, height: KNOB },
  knob: { position: 'absolute', width: KNOB, height: KNOB, borderRadius: KNOB / 2, borderWidth: 3 },
});
