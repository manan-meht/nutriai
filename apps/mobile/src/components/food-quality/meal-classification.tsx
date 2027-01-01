import { useState } from 'react';
import { View } from 'react-native';

import {
  CATEGORY_LABELS,
  DISCRETIONARY_TYPES,
  type ClassificationSource,
  type DiscretionaryType,
  type FoodQualityCategory,
  type FoodQualityComponent,
  type FoodQualityConfidence,
  type FoodQualityMealDetail,
} from '@nutriai/dashboard-core';

import { useFoodQualityAction, type FoodQualitySend } from '@/lib/food-quality';
import { clockTime, dayMonthIn, mealLabel } from '@/lib/guidance-format';

import { MealPhoto } from '../guidance/meal-photo';
import { Button, Check, Chip, ErrorText, Input, kcal, Quiet, Select, styles, T, usePalette } from './parts';

// One meal's classification: what counted, why, how sure it is, and the way
// to put it right. Mirrors the web's MealClassification.tsx.

const CONFIDENCE: Record<FoodQualityConfidence, string> = { HIGH: 'High confidence', MEDIUM: 'Medium confidence', LOW: 'Low confidence' };
const SOURCE: Partial<Record<ClassificationSource, string>> = {
  USER_CONFIRMED: 'Confirmed',
  USER_CORRECTED: 'Corrected',
  COACH_CORRECTED: 'Corrected by coach',
  SAVED_RULE: 'Saved food',
};
type Choice = Exclude<FoodQualityCategory, 'UNKNOWN'>;
const CHOICES: Array<{ value: Choice; label: string }> = (['WHOLE_FOOD', 'TRADITIONAL_PREPARATION', 'FUNCTIONAL_PROCESSED', 'DISCRETIONARY', 'MIXED'] as const).map((value) => ({
  value,
  label: CATEGORY_LABELS[value],
}));
const TYPES = DISCRETIONARY_TYPES.map((t) => ({ value: t.id, label: t.label }));

export interface MealContext {
  send: FoodQualitySend;
  timezone: string;
  canCorrect: boolean;
  canReview: boolean;
  /** Who a saved food would apply to: "you", or a first name. */
  savedFor: string;
  onChanged: () => void;
}

const when = (meal: FoodQualityMealDetail, timezone: string) => `${dayMonthIn(meal.loggedAt, timezone)}, ${clockTime(meal.loggedAt, timezone)}`;

export function QuestionCard({ meal, context, hideMeal }: { meal: FoodQualityMealDetail; context: MealContext; hideMeal?: boolean }) {
  const c = usePalette();
  const { run, pending, error } = useFoodQualityAction(context.send, context.onChanged);
  if (!meal.question) return null;
  return (
    <View style={{ backgroundColor: c.raised, borderRadius: 14, padding: hideMeal ? 0 : 14, gap: 12 }}>
      <View style={{ flexDirection: 'row', gap: 12 }}>
        {hideMeal ? null : <MealPhoto url={meal.photoUrl} mealId={meal.mealId} label={meal.title} />}
        <View style={{ flex: 1 }}>
          <T bold>{meal.question.text}</T>
          {hideMeal ? null : (
            <T variant="small" tone="secondary" style={{ marginTop: 2 }}>
              {meal.title} · {when(meal, context.timezone)}
            </T>
          )}
        </View>
      </View>
      <View style={styles.wrap}>
        {meal.question.options.map((o) => (
          <Chip key={o.id} label={o.label} disabled={pending} onPress={() => run('fq-answer', { mealId: meal.mealId, optionId: o.id })} />
        ))}
      </View>
      <ErrorText>{error}</ErrorText>
    </View>
  );
}

function CorrectionForm({ meal, food, context, onClose }: { meal: FoodQualityMealDetail; food: FoodQualityComponent; context: MealContext; onClose: () => void }) {
  const c = usePalette();
  const { run, pending, error } = useFoodQualityAction(context.send, context.onChanged);
  const [category, setCategory] = useState<Choice | ''>(food.category === 'UNKNOWN' ? '' : food.category);
  const [type, setType] = useState<DiscretionaryType>(food.discretionaryType ?? 'other');
  const [share, setShare] = useState(String(food.category === 'MIXED' && food.calories > 0 ? Math.round((food.discretionaryCalories / food.calories) * 100) : 50));
  const [reason, setReason] = useState('');
  const [remember, setRemember] = useState(false);
  const counts = category === 'DISCRETIONARY' || category === 'MIXED';
  const shareNumber = Number(share);
  const shareOk = category !== 'MIXED' || (shareNumber >= 1 && shareNumber <= 99);
  const self = context.savedFor === 'you';

  return (
    <View style={{ borderWidth: 1, borderColor: c.borderStrong, borderRadius: 14, padding: 14, gap: 12, marginTop: 8 }}>
      <Select label={`${food.name} is`} options={CHOICES} value={category} onChange={setCategory} />
      {counts && <Select label="Kind of food" options={TYPES} value={type} onChange={setType} />}
      {category === 'MIXED' && <Input label="How much of it is discretionary (%)" keyboardType="number-pad" maxLength={2} value={share} onChangeText={setShare} />}
      <Input label="Why (optional)" maxLength={200} value={reason} onChangeText={setReason} placeholder="Made at home with less sugar" />
      <Check
        checked={remember}
        onChange={setRemember}
        label={`Use this whenever ${self ? 'I log' : `${context.savedFor} logs`} ${food.name}`}
        hint={`It applies to ${self ? 'your' : `${context.savedFor}'s`} meals only.`}
      />
      <ErrorText>{error}</ErrorText>
      <View style={styles.wrap}>
        <Button
          label={pending ? 'Saving…' : 'Save'}
          disabled={pending || !category || !shareOk}
          onPress={() =>
            run(
              'fq-correct',
              {
                mealId: meal.mealId,
                componentKey: food.key,
                category,
                discretionaryType: counts ? type : null,
                discretionaryShare: category === 'MIXED' ? shareNumber / 100 : null,
                reason: reason.trim() || null,
                applyToFuture: remember,
              },
              onClose
            )
          }
        />
        <Button kind="secondary" label="Cancel" disabled={pending} onPress={onClose} />
      </View>
    </View>
  );
}

export function MealClassification({ meal, context }: { meal: FoodQualityMealDetail; context: MealContext }) {
  const c = usePalette();
  const [editing, setEditing] = useState<string | null>(null);
  const { run, pending, error } = useFoodQualityAction(context.send, context.onChanged);

  return (
    <View style={{ backgroundColor: c.raised, borderRadius: 14, padding: 14 }}>
      <View style={{ flexDirection: 'row', gap: 12 }}>
        <MealPhoto url={meal.photoUrl} mealId={meal.mealId} label={meal.title} />
        <View style={{ flex: 1 }}>
          <T bold>{meal.title}</T>
          <T variant="small" tone="secondary" style={{ marginTop: 2 }}>
            {mealLabel(meal.mealType)} · {when(meal, context.timezone)}
          </T>
          <T variant="small" style={{ marginTop: 4 }}>
            {kcal(meal.discretionaryKcal)} discretionary of {kcal(meal.totalKcal)}
          </T>
        </View>
      </View>
      {meal.pending ? (
        <T variant="small" tone="secondary" style={{ marginTop: 10 }}>
          This meal hasn&apos;t been classified yet.
        </T>
      ) : (
        <>
          <T variant="small" tone="secondary" style={{ marginTop: 10 }}>
            {meal.reason}{' '}
            <T variant="small" tone="muted">
              {CONFIDENCE[meal.confidence]}.
            </T>
          </T>
          {meal.components.map((food) => (
            <View key={food.key} style={{ borderTopWidth: 1, borderTopColor: c.borderStrong, paddingTop: 10, marginTop: 10 }}>
              <View style={styles.baseline}>
                <T variant="small" bold style={{ flexShrink: 1 }}>
                  {food.name}
                  {food.partOf ? (
                    <T variant="small" tone="muted">
                      {' '}
                      in {food.partOf}
                    </T>
                  ) : null}
                </T>
                <T variant="small" tone="secondary">
                  {kcal(food.calories)}
                </T>
              </View>
              <T variant="small" tone="secondary" style={{ marginTop: 2 }}>
                {CATEGORY_LABELS[food.category]}
                {food.category === 'MIXED' ? `, ${kcal(food.discretionaryCalories)} of it` : ''}
                {food.unknownCalories > 0 && food.category !== 'UNKNOWN' ? `, ${kcal(food.unknownCalories)} not settled` : ''}
                {SOURCE[food.source] ? ` · ${SOURCE[food.source]}` : ''}
              </T>
              {food.reason ? (
                <T variant="caption" tone="muted" style={{ marginTop: 2 }}>
                  {food.reason}
                </T>
              ) : null}
              {!context.canCorrect ? null : editing === food.key ? (
                <CorrectionForm meal={meal} food={food} context={context} onClose={() => setEditing(null)} />
              ) : (
                <Quiet label="Edit" accessibilityLabel={`Edit the classification of ${food.name}`} onPress={() => setEditing(food.key)} />
              )}
            </View>
          ))}
        </>
      )}
      {meal.question && context.canCorrect ? (
        <View style={{ borderTopWidth: 1, borderTopColor: c.borderStrong, paddingTop: 12, marginTop: 10 }}>
          <QuestionCard meal={meal} context={context} hideMeal />
        </View>
      ) : null}
      {context.canReview && meal.reviewStatus === 'unreviewed' ? (
        <View style={{ marginTop: 12 }}>
          <Button kind="secondary" label="Looks right" disabled={pending} onPress={() => run('fq-reviewed', { mealId: meal.mealId })} />
        </View>
      ) : null}
      <ErrorText>{error}</ErrorText>
    </View>
  );
}
