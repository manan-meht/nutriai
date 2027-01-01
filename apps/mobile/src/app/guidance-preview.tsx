import { useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Redirect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AccessCodeCard } from '@/components/access-code-card';
import { CoachFoodQuality } from '@/components/food-quality/coach-overview';
import { FoodQualityCard } from '@/components/food-quality/food-quality-card';
import { GuidanceModeSwitch, isSwitchView } from '@/components/guidance/guidance-mode-switch';
import { GuidanceSetupFrame, GuidanceSetupPanel } from '@/components/guidance/guidance-panel';
import { GuidanceScreen } from '@/components/guidance/guidance-screen';
import { OwnGuidanceHeader, OwnSharingCard } from '@/components/guidance/own-guidance-chrome';
import type { GuidanceActions, GuidanceResult } from '@/components/guidance/use-guidance';
import { ThemedView } from '@/components/themed-view';
import { GM } from '@/constants/guidance-theme';
import type { FoodQualitySend } from '@/lib/food-quality';
import { foodQualityPreviewOverview, foodQualityPreviewRange, foodQualityPreviewView } from '@/lib/food-quality-fixture';
import { guidancePreviewProposal, guidancePreviewResponse, type GuidancePreviewScenario } from '@/lib/guidance-fixture';
import { viewerFor } from '@/lib/guidance-format';
import type { GuidanceActionResult, GuidanceResponse } from '@/lib/guidance-types';

// DEVELOPMENT ONLY. Guidance mode's screens on SAMPLE data
// (lib/guidance-fixture.ts), with no sign-in and no network, for checking
// layout in the simulator: open tistramobile://guidance-preview (or
// /guidance-preview from the dev menu's URL). Actions answer "ok" after a
// moment and change nothing.
//
// Never reachable in a release build: outside __DEV__ it redirects home
// before rendering anything.

export default function GuidancePreviewRoute() {
  if (!__DEV__) return <Redirect href="/" />;
  return <GuidancePreview />;
}

/** "Code": the tracked person's own dashboard, signed in with a WhatsApp
 * code (app/end-user/dashboard.tsx), as a coach's client. */
type Scenario = GuidancePreviewScenario | 'code';

/** The self sample, as a coach's client sees it: set up by their coach,
 * and staying on. */
function asCoachClient(response: GuidanceResponse): GuidanceResponse {
  const view = response.view;
  return view.kind === 'active' ? { ...response, view: { ...view, activatedVia: 'coach', canReturnToTracking: false } } : response;
}

const SCENARIOS: Array<{ value: Scenario; label: string }> = [
  { value: 'self', label: 'Self' },
  { value: 'code', label: 'Code' },
  { value: 'family', label: 'Family' },
  { value: 'coach', label: 'Coach' },
  { value: 'setup', label: 'Setup' },
  { value: 'off', label: 'Off' },
  { value: 'paused', label: 'Paused' },
];

const later = <T,>(value: T, ms = 600) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));
const ok = (): Promise<GuidanceResult> => later({ ok: true });
/** Not a real code: it opens nothing. */
const sampleCode = () => later({ code: '000000', formattedCode: '000 000', expiresAt: '2026-11-15T07:00:00Z' });

const PREVIEW_ACTIONS: GuidanceActions = {
  planMeal: ok,
  turnOff: ok,
  cancelPlan: ok,
  confirmPlannedMeal: ok,
  setMealSkipped: ok,
  chooseHabit: ok,
  answerClarification: ok,
  addSupplement: ok,
  setSupplementTaken: ok,
  stopSupplement: ok,
};

const sendFoodQuality: FoodQualitySend = (op, body) =>
  later(op === 'fq-range' ? { ok: true, range: foodQualityPreviewRange(String(body?.from), String(body?.to)) } : { ok: true });
const foodQualityProps = { send: sendFoodQuality, onChanged: () => {} };

function GuidancePreview() {
  const insets = useSafeAreaInsets();
  const [scenario, setScenario] = useState<Scenario>('self');
  const setupScroll = useRef<ScrollView>(null);
  const data = useMemo(
    () => (scenario === 'code' ? asCoachClient(guidancePreviewResponse('self')) : guidancePreviewResponse(scenario)),
    [scenario]
  );
  const viewer = viewerFor({
    fullName: 'Kamlesh Mehta',
    isCoach: scenario === 'coach',
    relationshipType: scenario === 'self' || scenario === 'code' ? 'self' : 'family_caregiver',
  });

  const post = (op: string, body: Record<string, unknown> = {}): Promise<GuidanceActionResult> =>
    op === 'propose'
      ? later(guidancePreviewProposal((body.answers ?? {}) as Record<string, unknown>) as GuidanceActionResult)
      : later({ ok: true });

  const switchRow = (tone: 'guidance' | 'tracking') =>
    isSwitchView(data.view) ? (
      <GuidanceModeSwitch
        view={data.view}
        tone={tone}
        personName={viewer.kind === 'self' ? undefined : viewer.name}
        onTurnOn={() => setScenario('setup')}
        onTurnOff={() => later({ ok: true })}
        onChanged={() => setScenario('off')}
      />
    ) : null;

  const foodQuality = (
    <FoodQualityCard
      {...foodQualityProps}
      view={foodQualityPreviewView(scenario === 'coach' ? 'coach' : scenario === 'code' ? 'client' : 'self', { target: scenario === 'coach' ? 20 : 10 })}
      tone="guidance"
    />
  );

  let body;
  if (scenario === 'code' && data.view.kind === 'active' && data.dashboard) {
    body = (
      <GuidanceScreen
        guidance={data.dashboard}
        viewer={viewer}
        firstName="Kamlesh"
        actions={PREVIEW_ACTIONS}
        header={<OwnGuidanceHeader view={data.view} onSignOut={() => {}} onTurnOff={ok} onChanged={() => {}} />}
        footer={
          <OwnSharingCard accessList={[{ label: 'Your coach, Manan' }]} isPaused={false} pausing={false} onTogglePause={() => {}} />
        }
        foodQuality={foodQuality}
      />
    );
  } else if (data.view.kind === 'active' && data.dashboard) {
    body = (
      <GuidanceScreen
        guidance={data.dashboard}
        viewer={viewer}
        firstName="Kamlesh"
        actions={PREVIEW_ACTIONS}
        header={switchRow('guidance')}
        footer={
          viewer.kind === 'self' ? undefined : (
            <AccessCodeCard personName="Kamlesh Mehta" onGenerate={sampleCode} onRegenerate={sampleCode} onRevoke={() => later({ ok: true })} guidance />
          )
        }
        foodQuality={foodQuality}
      />
    );
  } else if (scenario === 'setup') {
    body = (
      <GuidanceSetupFrame scrollRef={setupScroll}>
        <GuidanceSetupPanel
          view={data.view}
          post={post}
          onDone={() => setScenario('self')}
          scrollToTop={() => setupScroll.current?.scrollTo({ y: 0, animated: false })}
        />
      </GuidanceSetupFrame>
    );
  } else {
    body = (
      <ThemedView style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ padding: 16, gap: 16 }} automaticallyAdjustKeyboardInsets>
          {switchRow('tracking')}
          <Text style={{ color: '#60646C', fontSize: 14 }}>
            The ordinary tracking screen would follow here. This is the switch as it leads that screen, then Food Quality as it shows
            there: on, not set up yet, and a coach&apos;s client list.
          </Text>
          <FoodQualityCard {...foodQualityProps} view={foodQualityPreviewView('self')} tone="tracking" />
          <FoodQualityCard {...foodQualityProps} view={foodQualityPreviewView('self', { off: true })} tone="tracking" />
          <CoachFoodQuality {...foodQualityProps} overview={foodQualityPreviewOverview} onOpenClient={() => {}} />
        </ScrollView>
      </ThemedView>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: GM.page }}>
      <View style={[styles.devBar, { paddingTop: insets.top + 6 }]}>
        <Text style={styles.devTitle}>Guidance preview · sample data · dev only</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
          {SCENARIOS.map((s) => {
            const on = s.value === scenario;
            return (
              <Pressable
                key={s.value}
                accessibilityRole="radio"
                accessibilityState={{ checked: on }}
                accessibilityLabel={`Preview: ${s.label}`}
                onPress={() => setScenario(s.value)}
                style={[styles.devChip, on && { backgroundColor: '#FDE68A' }]}
              >
                <Text style={{ color: '#1C1530', fontWeight: on ? '700' : '500', fontSize: 13 }}>{s.label}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>
      <View key={scenario} style={{ flex: 1 }}>
        {body}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  devBar: { backgroundColor: '#FEF3C7', paddingHorizontal: 12, paddingBottom: 8, gap: 6 },
  devTitle: { color: '#78350F', fontSize: 12, fontWeight: '700' },
  devChip: { minHeight: 44, paddingHorizontal: 14, borderRadius: 999, borderWidth: 1, borderColor: '#D97706', justifyContent: 'center' },
});
