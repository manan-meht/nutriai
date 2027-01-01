import { useState, type ReactNode } from 'react';
import { KeyboardAvoidingView, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  WHAT_COUNTS_SEPARATE_TEXT,
  WHAT_COUNTS_TEXT,
  formatPercentage,
  percentageRange,
  planningBudget,
  statusLine,
  targetOwnershipText,
  type FoodQualityContributor,
  type FoodQualityMealDetail,
  type FoodQualityPeriod,
  type FoodQualityRange,
  type FoodQualityView,
} from '@nutriai/dashboard-core';

import { GM_TAP } from '@/constants/guidance-theme';
import { useFoodQualityAction, type FoodQualitySend } from '@/lib/food-quality';
import { formatDay } from '@/lib/guidance-format';

import { GoalEditor } from './goal-editor';
import { MealClassification, QuestionCard, type MealContext } from './meal-classification';
import { RangeCalendar } from './range-calendar';
import { Card, Chevron, Chip, ErrorText, kcal, Quiet, StatusPill, styles as ui, T, TargetBar, usePalette } from './parts';
import { TrendChart } from './trend-chart';

// The full picture, over the screen it was opened from. Mirrors the web's
// FoodQualityDetail.tsx.

type Days = '7' | '30' | 'custom';
const SHOW_FIRST = 5;
const QUESTIONS_FIRST = 3;

function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <Card>
      <View style={[ui.row, { marginBottom: 12 }]}>
        <T variant="title" accessibilityRole="header" style={{ flexShrink: 1 }}>
          {title}
        </T>
        {aside}
      </View>
      {children}
    </Card>
  );
}

/** A card that opens and closes. */
function Disclosure({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Card>
      <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)} style={[ui.row, { minHeight: 32 }]} hitSlop={8}>
        <T variant="title" style={{ flexShrink: 1 }}>
          {title}
        </T>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          {count != null ? (
            <T variant="small" tone="secondary">
              {count}
            </T>
          ) : null}
          <Chevron direction={open ? 'up' : 'down'} />
        </View>
      </Pressable>
      {open ? <View style={{ marginTop: 12 }}>{children}</View> : null}
    </Card>
  );
}

function Figure({ label, value, sub, width = '50%' }: { label: string; value: string; sub?: string; width?: '50%' | '33.33%' }) {
  return (
    <View style={{ width, paddingRight: 12 }} accessible accessibilityLabel={`${label}: ${value}${sub ? `, ${sub}` : ''}`}>
      <T variant="small" tone="secondary">
        {label}
      </T>
      <T variant="heading" style={{ marginTop: 2 }}>
        {value}
      </T>
      {sub ? (
        <T variant="caption" tone="muted">
          {sub}
        </T>
      ) : null}
    </View>
  );
}

function Summary({ view, period }: { view: FoodQualityView; period: FoodQualityPeriod }) {
  const c = usePalette();
  const target = period.targetPercentage;
  const budget = target == null ? null : planningBudget(view.dailyCalorieGoal, target);
  return (
    <Card>
      <T variant="display">{percentageRange(period) ?? '–'}</T>
      <T tone="secondary">discretionary calories{target == null ? '' : ` · target under ${formatPercentage(target)}`}</T>
      <View style={{ marginTop: 12 }}>
        <StatusPill status={period.status} />
      </View>
      <View style={{ marginTop: 14 }}>
        <TargetBar period={period} />
      </View>
      <T style={{ marginTop: 12 }}>{statusLine(period, view)}</T>
      <View style={[styles.figures, { borderTopColor: c.borderStrong }]}>
        <Figure label="Discretionary calories" value={kcal(period.discretionaryKcal)} sub={period.unknownKcal > 0 ? `${kcal(period.unknownKcal)} not settled yet` : undefined} />
        <Figure label="Total calories" value={kcal(period.totalKcal)} />
        {budget && <Figure label="Daily planning budget" value={`Up to ${kcal(budget.dailyKcal)}`} />}
        {budget && <Figure label="Weekly planning budget" value={`Up to ${kcal(budget.weeklyKcal)}`} />}
        <Figure
          label="Meals logged"
          value={`${period.loggedDays} of ${period.days} days`}
          sub={period.classifiedShare == null ? undefined : `${Math.floor(period.classifiedShare * 100)}% of calories classified`}
        />
      </View>
      <T variant="caption" tone="muted" style={{ marginTop: 12 }}>
        {budget
          ? "The budgets come from the daily calorie goal, for planning. The percentage is worked out from the calories actually logged, and there's no need to use the whole budget."
          : 'Set a daily calorie goal to see the target in calories.'}
        {period.targetChanged ? ' The target changed during these days, so this is their average, weighted by what was logged.' : ''}
      </T>
    </Card>
  );
}

function RankBar({ share }: { share: number }) {
  const c = usePalette();
  return (
    <View style={[styles.rank, { backgroundColor: c.track }]} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      <View style={{ width: `${Math.max(1, share * 100)}%`, backgroundColor: c.accent, borderRadius: 3 }} />
    </View>
  );
}

function Contributors({ list, meals, context }: { list: FoodQualityContributor[]; meals: Record<string, FoodQualityMealDetail>; context: MealContext }) {
  const c = usePalette();
  const [open, setOpen] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  if (list.length === 0) {
    return (
      <T variant="small" tone="secondary">
        No discretionary foods in these days.
      </T>
    );
  }
  return (
    <>
      {(all ? list : list.slice(0, SHOW_FIRST)).map((f, i) => {
        const expanded = open === f.key;
        const shown = f.mealIds.map((m) => meals[m]).filter(Boolean);
        const times = f.times === 1 ? 'Once' : `${f.times} times`;
        return (
          <View key={f.key} style={i > 0 && { borderTopWidth: 1, borderTopColor: c.borderStrong, marginTop: 12, paddingTop: 12 }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${f.name}, ${kcal(f.discretionaryKcal)}, ${times}`}
              accessibilityState={{ expanded }}
              onPress={() => setOpen(expanded ? null : f.key)}
            >
              <View style={ui.row}>
                <View style={{ flexShrink: 1 }}>
                  <T bold>{f.name}</T>
                  <T variant="small" tone="secondary">
                    {times}
                  </T>
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <T>{kcal(f.discretionaryKcal)}</T>
                  <Chevron direction={expanded ? 'up' : 'down'} />
                </View>
              </View>
              <RankBar share={f.discretionaryKcal / list[0].discretionaryKcal} />
            </Pressable>
            {expanded && (
              <View style={{ gap: 12, marginTop: 12 }}>
                {shown.map((m) => (
                  <MealClassification key={m.mealId} meal={m} context={context} />
                ))}
                {f.times > shown.length ? (
                  <T variant="caption" tone="muted">
                    Showing the {shown.length} most recent of {f.times}.
                  </T>
                ) : null}
              </View>
            )}
          </View>
        );
      })}
      {list.length > SHOW_FIRST ? <Quiet label={all ? 'Show fewer' : `Show all ${list.length}`} onPress={() => setAll(!all)} /> : null}
    </>
  );
}

function TargetSection({ view, send, onChanged }: { view: FoodQualityView; send: FoodQualitySend; onChanged: () => void }) {
  const c = usePalette();
  const [editing, setEditing] = useState(false);
  const [history, setHistory] = useState(false);
  const { run, pending, error } = useFoodQualityAction(send, onChanged);
  const { goal, permissions, goalHistory } = view;
  const canEdit = (permissions.setTarget || permissions.enable) && !!goal?.enabled;
  return (
    <Section title="Target" aside={canEdit && !editing ? <Quiet label="Change" accessibilityLabel="Change the target" onPress={() => setEditing(true)} /> : undefined}>
      {editing ? (
        <GoalEditor
          initialPercentage={goal?.targetPercentage ?? 10}
          initialClientCanEdit={goal?.clientCanEdit}
          lockLabel={permissions.lock ? `Let ${view.name ?? 'them'} change this target` : undefined}
          dailyCalorieGoal={view.dailyCalorieGoal}
          submitLabel="Save target"
          isOn={!!goal?.enabled}
          turnOffLabel={permissions.enable ? 'Turn off Food Quality' : undefined}
          pending={pending}
          error={error}
          note="A new target applies from today. Earlier days keep the target they had."
          onCancel={() => setEditing(false)}
          onSave={(change) => run('fq-goal', { ...change }, () => setEditing(false))}
        />
      ) : goal ? (
        <>
          <T variant="title">Under {formatPercentage(goal.targetPercentage)}</T>
          <T variant="small" tone="secondary" style={{ marginTop: 2 }}>
            {targetOwnershipText(view)}
          </T>
        </>
      ) : null}
      {goalHistory.length > 1 && (
        <>
          <Quiet label={history ? 'Hide target history' : 'Target history'} expanded={history} onPress={() => setHistory(!history)} />
          {history &&
            goalHistory.map((g) => (
              <View key={g.id} style={[ui.baseline, { borderTopWidth: 1, borderTopColor: c.border, paddingVertical: 8 }]}>
                <T variant="small" style={{ flexShrink: 1 }}>
                  {g.enabled ? `Under ${formatPercentage(g.targetPercentage)}` : 'Switched off'} by {g.setByText}
                </T>
                <T variant="small" tone="secondary">
                  {g.to == null ? `Since ${formatDay(g.from)}` : g.from === g.to ? `${formatDay(g.from)}, replaced that day` : `From ${formatDay(g.from)}`}
                </T>
              </View>
            ))}
        </>
      )}
    </Section>
  );
}

function CoachNotes({ view }: { view: FoodQualityView }) {
  const { opportunities, insights, frequentFoods, sevenDays, previousSevenDays, thirtyDays } = view.data!;
  // The opportunities already include the insights that suggest a change.
  const points = [...opportunities, ...insights.filter((i) => i.kind === 'progress' || i.kind === 'encouragement').map((i) => i.text)];
  const figure = (p: FoodQualityPeriod) => percentageRange(p) ?? 'No meals';
  return (
    <Section title="For your next check-in">
      <View style={{ flexDirection: 'row' }}>
        <Figure width="33.33%" label="This week" value={figure(sevenDays)} />
        <Figure width="33.33%" label="Week before" value={figure(previousSevenDays)} />
        <Figure width="33.33%" label="30 days" value={figure(thirtyDays)} />
      </View>
      {points.map((p) => (
        <View key={p} style={{ flexDirection: 'row', gap: 8, marginTop: 12 }}>
          <T variant="small" tone="muted">
            •
          </T>
          <T variant="small" style={{ flex: 1 }}>
            {p}
          </T>
        </View>
      ))}
      {frequentFoods.length > 0 && (
        <T variant="small" tone="secondary" style={{ marginTop: 14 }}>
          <T variant="small" bold>
            Most frequent in 30 days:
          </T>{' '}
          {frequentFoods.map((f) => `${f.name} (${f.times})`).join(', ')}.
        </T>
      )}
    </Section>
  );
}

function SavedFoods({ view, send, onChanged }: { view: FoodQualityView; send: FoodQualitySend; onChanged: () => void }) {
  const c = usePalette();
  const { run, pending, error } = useFoodQualityAction(send, onChanged);
  const foods = view.data!.savedFoods;
  if (foods.length === 0) return null;
  return (
    <Disclosure title="Saved foods" count={foods.length}>
      <T variant="small" tone="secondary">
        Used for {view.name ? `${view.name}'s` : 'your'} future meals, so the same question isn&apos;t asked twice.
      </T>
      {foods.map((f) => (
        <View key={f.id} style={[ui.row, { borderTopWidth: 1, borderTopColor: c.border, paddingTop: 10, marginTop: 10 }]}>
          <View style={{ flex: 1 }}>
            <T variant="small" bold>
              {f.name}
            </T>
            <T variant="small" tone="secondary">
              {f.detail} · confirmed by {f.byText}
            </T>
          </View>
          {view.permissions.correct ? <Quiet label="Forget" accessibilityLabel={`Forget ${f.name}`} disabled={pending} onPress={() => run('fq-forget', { ruleId: f.id })} /> : null}
        </View>
      ))}
      <ErrorText>{error}</ErrorText>
    </Disclosure>
  );
}

export function FoodQualityDetail({ view, send, onChanged: refreshView, onClose }: { view: FoodQualityView; send: FoodQualitySend; onChanged: () => void; onClose: () => void }) {
  const c = usePalette();
  const insets = useSafeAreaInsets();
  const [days, setDays] = useState<Days>('7');
  const [custom, setCustom] = useState<FoodQualityRange | null>(null);
  const [rangeError, setRangeError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [choosing, setChoosing] = useState(true);
  const [allQuestions, setAllQuestions] = useState(false);

  async function loadRange(range: { from: string; to: string }) {
    setRangeError(null);
    setLoading(true);
    const result = await send('fq-range', range);
    setLoading(false);
    if (result.ok) {
      setCustom(result.range as FoodQualityRange);
      setChoosing(false);
    } else setRangeError(result.message || "Those days couldn't be loaded. Please try again.");
  }
  // A correction changes the chosen dates too.
  const onChanged = () => {
    refreshView();
    if (custom) void loadRange({ from: custom.period.from, to: custom.period.to });
  };

  const data = view.data!;
  const key = days === '7' ? ('sevenDays' as const) : ('thirtyDays' as const);
  const shown: FoodQualityRange | null =
    days === 'custom'
      ? custom
      : { period: data[key], trend: days === '7' ? data.trend.slice(-7) : data.trend, contributors: data.contributors[key], categories: data.categories[key], meals: data.meals };
  const context: MealContext = {
    send,
    timezone: view.timezone,
    canCorrect: view.permissions.correct,
    canReview: view.permissions.review,
    savedFor: view.reader === 'self' ? 'you' : (view.name ?? 'them'),
    onChanged,
  };
  const reviewing = data.toReview.map((m) => data.meals[m]).filter(Boolean);
  const questions = view.permissions.correct ? reviewing.filter((m) => m.question) : [];
  // What's left for a coach to look at without a question to answer.
  const unsettled = view.permissions.review ? reviewing.filter((m) => !m.question) : [];

  return (
    <Modal visible animationType="slide" presentationStyle="fullScreen" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <StatusBar style={c.dark ? 'light' : 'dark'} />
      <KeyboardAvoidingView style={{ flex: 1, backgroundColor: c.page }} behavior="padding">
        <View style={[styles.header, { paddingTop: insets.top, borderBottomColor: c.borderStrong }]}>
          <Pressable accessibilityRole="button" accessibilityLabel="Close Food Quality" onPress={onClose} hitSlop={8} style={styles.close}>
            <View style={{ transform: [{ rotate: '180deg' }] }}>
              <Chevron direction="right" />
            </View>
          </Pressable>
          <T variant="heading" accessibilityRole="header" numberOfLines={1} style={{ flex: 1 }}>
            {view.name ? `${view.name}'s Food Quality` : 'Food Quality'}
          </T>
        </View>
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 40, gap: 16 }} keyboardShouldPersistTaps="handled">
          <View style={ui.wrap} accessibilityRole="radiogroup" accessibilityLabel="Dates">
            {(['7', '30', 'custom'] as const).map((d) => (
              <Chip
                key={d}
                role="radio"
                label={d === 'custom' ? 'Choose dates' : `${d} days`}
                selected={days === d}
                onPress={() => setDays(d)}
              />
            ))}
          </View>
          {days === 'custom' ? (
            <Card>
              {custom && !choosing ? (
                <View style={ui.row}>
                  <T bold style={{ flexShrink: 1 }}>
                    {formatDay(custom.period.from)} to {formatDay(custom.period.to)}
                  </T>
                  <Quiet label="Change" accessibilityLabel="Change the dates" onPress={() => setChoosing(true)} />
                </View>
              ) : (
                <RangeCalendar today={view.today} pending={loading} onChoose={(range) => void loadRange(range)} />
              )}
              <ErrorText>{rangeError}</ErrorText>
            </Card>
          ) : null}

          {shown ? (
            <>
              <Summary view={view} period={shown.period} />
              {view.role === 'coach' ? (
                <CoachNotes view={view} />
              ) : days === '7' && data.insights.length > 0 ? (
                <View style={{ backgroundColor: c.accentSoft, borderRadius: 18, padding: 18, gap: 10 }}>
                  {data.insights.map((i) => (
                    <T key={i.id}>{i.text}</T>
                  ))}
                </View>
              ) : null}
              <Section title="Day by day">
                <TrendChart key={`${shown.period.from}-${shown.period.to}`} points={shown.trend} />
              </Section>
              <Section title="Biggest contributors">
                <Contributors key={days} list={shown.contributors} meals={shown.meals} context={context} />
              </Section>
              <Section title="By kind of food">
                {shown.categories.length === 0 ? (
                  <T variant="small" tone="secondary">
                    Nothing to group in these days.
                  </T>
                ) : (
                  shown.categories.map((k, i) => (
                    <View key={k.type} style={{ marginTop: i > 0 ? 14 : 0 }} accessible accessibilityLabel={`${k.label}: ${kcal(k.kcal)}, ${Math.round(k.share * 100)}%`}>
                      <View style={ui.baseline}>
                        <T variant="small" bold style={{ flexShrink: 1 }}>
                          {k.label}
                        </T>
                        <T variant="small" tone="secondary">
                          {kcal(k.kcal)} · {Math.round(k.share * 100)}%
                        </T>
                      </View>
                      <RankBar share={k.kcal / shown.categories[0].kcal} />
                    </View>
                  ))
                )}
              </Section>
            </>
          ) : null}

          {questions.length > 0 && (
            <Section title="Settle these to get a clearer figure">
              <View style={{ gap: 12 }}>
                {(allQuestions ? questions : questions.slice(0, QUESTIONS_FIRST)).map((m) => (
                  <QuestionCard key={m.mealId} meal={m} context={context} />
                ))}
              </View>
              {questions.length > QUESTIONS_FIRST && !allQuestions ? <Quiet label={`Show ${questions.length - QUESTIONS_FIRST} more`} onPress={() => setAllQuestions(true)} /> : null}
            </Section>
          )}
          {unsettled.length > 0 && (
            <Section title="Meals to review">
              <View style={{ gap: 12 }}>
                {unsettled.map((m) => (
                  <MealClassification key={m.mealId} meal={m} context={context} />
                ))}
              </View>
            </Section>
          )}

          <TargetSection view={view} send={send} onChanged={onChanged} />
          <SavedFoods view={view} send={send} onChanged={onChanged} />
          {data.corrections.length > 0 && (
            <Disclosure title="Corrections" count={data.corrections.length}>
              {data.corrections.map((x, i) => (
                <View key={x.id} style={i > 0 && { borderTopWidth: 1, borderTopColor: c.border, paddingTop: 10, marginTop: 10 }}>
                  <T variant="small" bold>
                    {x.foodName}
                  </T>
                  <T variant="small" tone="secondary">
                    {x.from} → {x.to}
                  </T>
                  <T variant="caption" tone="muted">
                    By {x.byText}, {formatDay(x.at.slice(0, 10))}
                    {x.appliesToFuture ? ' · used for future meals' : ''}
                    {x.reason ? ` · ${x.reason}` : ''}
                  </T>
                </View>
              ))}
            </Disclosure>
          )}
          <Disclosure title="What counts?">
            <T tone="secondary">{WHAT_COUNTS_TEXT}</T>
            <T tone="secondary" style={{ marginTop: 10 }}>
              {WHAT_COUNTS_SEPARATE_TEXT}
            </T>
          </Disclosure>
          <T variant="caption" tone="muted">
            Calories are estimates from photos and descriptions.
          </T>
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  // A whole point, not a hairline: a third of a point up here puts all the
  // text below at fractions of a pixel, and iOS then drops the last line of
  // some paragraphs.
  header: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, borderBottomWidth: 1 },
  close: { width: GM_TAP, height: GM_TAP + 8, alignItems: 'center', justifyContent: 'center' },
  figures: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 14, borderTopWidth: 1, marginTop: 16, paddingTop: 16 },
  rank: { height: 6, borderRadius: 3, marginTop: 8, overflow: 'hidden', flexDirection: 'row' },
});
