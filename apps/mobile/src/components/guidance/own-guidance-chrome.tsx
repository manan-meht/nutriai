import { StyleSheet, View } from 'react-native';

import { GM } from '@/constants/guidance-theme';
import type { GuidanceView } from '@/lib/guidance-types';

import { GuidanceModeSwitch } from './guidance-mode-switch';
import { Card, GText, QuietButton, SecondaryButton } from './ui';
import type { GuidanceResult } from './use-guidance';

// What the Guidance screen carries above and below its tabs on the tracked
// person's own dashboard, the one they signed in to with a WhatsApp code
// (app/end-user/dashboard.tsx). Their own screen has no account menu, so
// signing out and the sharing controls come along into Guidance.

/** Sign out, then the Guidance mode switch. Setup isn't offered on this
 * screen, so the switch only ever turns Guidance off: for a family contact,
 * since a coach client's stays on. */
export function OwnGuidanceHeader({
  view,
  onSignOut,
  onTurnOff,
  onChanged,
}: {
  view: Extract<GuidanceView, { kind: 'active' }>;
  onSignOut: () => void;
  onTurnOff?: () => Promise<GuidanceResult>;
  onChanged: () => void;
}) {
  return (
    <View style={styles.header}>
      <View style={styles.signOut}>
        <QuietButton label="Sign out" color={GM.textSecondary} onPress={onSignOut} />
      </View>
      <GuidanceModeSwitch view={view} tone="guidance" onTurnOn={() => {}} onTurnOff={onTurnOff} onChanged={onChanged} />
    </View>
  );
}

/** Who can see their meals, and pausing that, as on the tracking screen. */
export function OwnSharingCard({
  accessList,
  isPaused,
  pausing,
  onTogglePause,
}: {
  accessList: { label: string }[];
  isPaused: boolean;
  pausing: boolean;
  onTogglePause: () => void;
}) {
  return (
    <Card>
      <GText variant="eyebrow" tone="muted">
        Who has access
      </GText>
      <View style={styles.list}>
        {accessList.length === 0 ? (
          <GText variant="small" tone="secondary">
            No one else currently has access.
          </GText>
        ) : (
          accessList.map((entry, i) => (
            <GText key={i} variant="small" tone="secondary">
              {entry.label}
            </GText>
          ))
        )}
      </View>
      <View style={styles.pause}>
        <SecondaryButton label={isPaused ? 'Resume sharing' : 'Pause sharing'} disabled={pausing} onPress={onTogglePause} />
      </View>
      <GText variant="caption" tone="muted" style={styles.note}>
        {isPaused
          ? "New meals you log won't be shared until you resume."
          : 'Pausing keeps your WhatsApp logging working. It just stops sharing new meals.'}
      </GText>
    </Card>
  );
}

const styles = StyleSheet.create({
  header: { gap: 8 },
  signOut: { flexDirection: 'row', justifyContent: 'flex-end' },
  list: { marginTop: 8, gap: 4 },
  pause: { marginTop: 16 },
  note: { marginTop: 8 },
});
