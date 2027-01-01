import {
  addDays,
  assessMeal,
  biggestContributors,
  categoryBreakdown,
  coachingOpportunities,
  dailyTrend,
  foodQualityInsights,
  summarizePeriod,
  type FoodQualityGoal,
  type FoodQualityMeal,
  type FoodQualityMealDetail,
  type FoodQualityOverview,
  type FoodQualityRange,
  type FoodQualityView,
} from '@nutriai/dashboard-core';

// SAMPLE DATA for app/guidance-preview.tsx (development only): an invented
// person's meals, put through the real rules and sums.

const TODAY = '2026-11-14';
type Food = [name: string, kcal: number];
const DAYS: Array<Array<[time: string, type: string, foods: Food[]]>> = [
  [['08:10', 'breakfast', [['Masala dosa', 380], ['Filter coffee with milk', 70]]], ['13:00', 'lunch', [['Dal', 220], ['Rice', 260], ['Bhindi sabzi', 140]]], ['16:30', 'snack', [['Chocolate brownie', 350]]], ['20:00', 'dinner', [['Roti', 240], ['Paneer curry', 380]]]],
  [['08:30', 'breakfast', [['Oats', 220], ['Banana', 100], ['Whey protein', 120]]], ['13:30', 'lunch', [['Chicken biryani', 650]]], ['17:00', 'snack', [['Potato chips', 160], ['Cola', 140]]], ['20:30', 'dinner', [['Grilled fish', 320], ['Salad', 90]]]],
  [['09:00', 'breakfast', [['Poha', 280]]], ['13:00', 'lunch', [['Pizza', 620]]], ['20:00', 'dinner', [['Khichdi', 420], ['Curd', 90]]]],
  [['08:00', 'breakfast', [['Idli', 240], ['Sambar', 130]]], ['13:00', 'lunch', [['Rajma', 260], ['Rice', 260]]], ['16:00', 'snack', [['Biscuits', 130], ['Tea with sugar', 60]]], ['20:00', 'dinner', [['Roti', 240], ['Dal', 220]]]],
  [],
  [['08:00', 'breakfast', [['Eggs', 160], ['Wholegrain bread', 180]]], ['13:00', 'lunch', [['Curd rice', 380]]], ['16:00', 'snack', [['Bubble tea', 320]]], ['20:00', 'dinner', [['Chicken curry', 420], ['Rice', 260]]]],
];

function sampleMeals(): { engine: FoodQualityMeal[]; details: Record<string, FoodQualityMealDetail> } {
  const engine: FoodQualityMeal[] = [];
  const details: Record<string, FoodQualityMealDetail> = {};
  for (let ago = 0; ago < 90; ago++) {
    const localDate = addDays(TODAY, -ago);
    DAYS[(ago * 5 + (ago > 14 ? 1 : 0)) % DAYS.length].forEach(([time, mealType, foods], i) => {
      const mealId = `sample-${ago}-${i}`;
      const totalKcal = foods.reduce((sum, [, kcal]) => sum + kcal, 0);
      const q = assessMeal({ foods: foods.map(([name, calories]) => ({ name, calories })), totalCalories: totalKcal });
      engine.push({
        mealId,
        localDate,
        localHour: Number(time.slice(0, 2)),
        totalKcal,
        quality: {
          totalKcal,
          discretionaryKcal: q.discretionaryCalories,
          unknownKcal: q.unknownCalories,
          upfKcal: q.upfCalories,
          novaUnknownKcal: q.novaUnknownCalories,
          alcoholKcal: q.alcoholCalories,
          components: q.components,
        },
      });
      details[mealId] = {
        mealId,
        loggedAt: `${localDate}T${time}:00+05:30`,
        localDate,
        mealType,
        title: foods.map(([name]) => name).join(', '),
        photoUrl: null,
        totalKcal,
        discretionaryKcal: q.discretionaryCalories,
        unknownKcal: q.unknownCalories,
        classification: q.classification,
        confidence: q.confidence,
        source: q.source,
        reason: q.reason,
        components: q.components,
        question: q.question,
        reviewStatus: q.question ? 'unreviewed' : 'not_needed',
        pending: false,
        frameworkVersion: q.frameworkVersion,
      };
    });
  }
  return { engine, details };
}

function goals(targetPercentage: number, setBy: 'coach' | 'self'): FoodQualityGoal[] {
  const current: FoodQualityGoal = {
    id: 'sample-2',
    targetPercentage,
    enabled: true,
    setBy,
    setByName: null,
    clientCanEdit: false,
    effectiveFrom: '2026-10-28',
    effectiveTo: null,
    origin: 'individual',
    createdAt: '2026-10-28T00:00:00Z',
  };
  return [current, { ...current, id: 'sample-1', targetPercentage: 15, effectiveFrom: '2026-10-01', effectiveTo: '2026-10-28' }];
}

export function foodQualityPreviewRange(from: string, to: string, targetPercentage = 10): FoodQualityRange {
  const { engine, details } = sampleMeals();
  const set = goals(targetPercentage, 'self');
  return {
    period: summarizePeriod({ meals: engine, goals: set, from, to }),
    trend: dailyTrend({ meals: engine, goals: set, from, to }),
    contributors: biggestContributors(engine, from, to),
    categories: categoryBreakdown(engine, from, to),
    meals: details,
  };
}

/** `who`: the person themselves, their coach, or the client of a coach. */
export function foodQualityPreviewView(who: 'self' | 'coach' | 'client', options: { target?: number; off?: boolean } = {}): FoodQualityView {
  const { engine, details } = sampleMeals();
  const set = goals(options.target ?? 10, who === 'self' ? 'self' : 'coach');
  const period = (days: number, ago = 0) => summarizePeriod({ meals: engine, goals: set, from: addDays(TODAY, -(days - 1) - ago), to: addDays(TODAY, -ago) });
  const weeks = [period(7), period(7, 7), period(7, 14)];
  const week = { from: addDays(TODAY, -6), contributors: biggestContributors(engine, addDays(TODAY, -6), TODAY), categories: categoryBreakdown(engine, addDays(TODAY, -6), TODAY) };
  const month = { from: addDays(TODAY, -29), contributors: biggestContributors(engine, addDays(TODAY, -29), TODAY), categories: categoryBreakdown(engine, addDays(TODAY, -29), TODAY) };
  const coach = who === 'coach';
  const name = coach ? 'Kamlesh' : null;
  const insights = foodQualityInsights({
    weeks,
    categories: week.categories,
    contributors: week.contributors,
    meals: engine,
    context: { reader: coach ? 'supporter' : 'self', name, avoids: [] },
  });
  const toReview = Object.values(details)
    .filter((m) => m.question)
    .slice(0, 5)
    .map((m) => m.mealId);
  const entries = set.map((g) => ({
    id: g.id,
    targetPercentage: g.targetPercentage,
    enabled: true,
    clientCanEdit: false,
    setByText: who === 'client' ? 'your coach, Ravi' : 'you',
    from: g.effectiveFrom,
    to: g.effectiveTo,
    changedAt: g.createdAt,
  }));
  return {
    state: options.off ? 'off' : 'on',
    reader: coach ? 'supporter' : 'self',
    role: coach ? 'coach' : who === 'client' ? 'person' : 'self',
    name,
    isCoachClient: who !== 'self',
    permissions: { setTarget: who !== 'client', enable: who !== 'client', lock: coach, correct: true, review: coach },
    goal: options.off ? null : entries[0],
    dailyCalorieGoal: 2000,
    timezone: 'Asia/Kolkata',
    today: TODAY,
    data: options.off
      ? null
      : {
          todayPeriod: period(1),
          sevenDays: weeks[0],
          previousSevenDays: weeks[1],
          thirtyDays: period(30),
          trend: dailyTrend({ meals: engine, goals: set, from: month.from, to: TODAY }),
          contributors: { sevenDays: week.contributors, thirtyDays: month.contributors },
          categories: { sevenDays: week.categories, thirtyDays: month.categories },
          insights,
          meals: details,
          toReview,
          corrections: coach
            ? [{ id: 'sample', mealId: 'sample-1-0', foodName: 'Ladoo', from: 'Not classified yet', to: 'Discretionary, desserts and sweets', byText: 'you', reason: 'Shop bought', appliesToFuture: true, at: '2026-11-11T10:00:00Z' }]
            : [],
          savedFoods: [{ id: 'sample', name: 'Protein laddoo', detail: 'Nutritious processed food, homemade', byText: 'you', confirmedAt: '2026-11-02T00:00:00Z' }],
          frequentFoods: coach ? [...month.contributors].sort((a, b) => b.times - a.times).slice(0, 5).map((f) => ({ name: f.name, times: f.times })) : [],
          opportunities: coach ? coachingOpportunities({ weeks, insights, mealsToReview: toReview.length, name: 'Kamlesh' }) : [],
        },
    goalHistory: options.off ? [] : entries,
  };
}

type Row = FoodQualityOverview['clients'][number];
const row = (name: string, target: number | null, week: number | null, month: number | null, status: Row['status'], extra: Partial<Row> = {}): Row => ({
  clientId: name,
  name,
  enabled: target != null,
  targetPercentage: target,
  clientCanEdit: false,
  setByText: 'you',
  individuallySet: name === 'Kamlesh Mehta',
  sevenDays: week == null ? null : { percentage: week, maxPercentage: week, difference: week - (target ?? 0) },
  thirtyDays: { percentage: month },
  status,
  trend: null,
  classifiedShare: 1,
  mealsToReview: 0,
  sharingPaused: false,
  ...extra,
});

export const foodQualityPreviewOverview: FoodQualityOverview = {
  coachDefault: { targetPercentage: 10, enabled: true, clientCanEdit: false },
  clients: [
    row('Kamlesh Mehta', 10, 7.2, 8.1, 'within_target', { trend: { change: -2.1, direction: 'improving' } }),
    row('Bharat Krishnamurthy', 15, 18.4, 16.2, 'above_target', { mealsToReview: 2 }),
    row('Chitra', 10, 9.8, 12.3, 'needs_review', { sevenDays: { percentage: 9.8, maxPercentage: 13.1, difference: -0.2 }, classifiedShare: 0.96 }),
    row('Dev', null, null, null, null),
  ],
};
