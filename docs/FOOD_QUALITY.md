# Food Quality

Food Quality shows how much of what someone eats comes from foods with limited nutritional value, as a share of all the calories they log. The person or their coach sets a target, called the Discretionary Calorie Budget.

It's a coaching guide, not a medical limit. It sits beside calories, protein, fibre and the other goals and changes none of them.

**State on 1 January 2027:** built and off. Nothing in it runs until migration 0072 is applied and `FOOD_QUALITY_ENABLED` is set. See [Turning it on](#turning-it-on).

## Words

| | |
|---|---|
| Food Quality | the feature |
| Discretionary Calories | calories from foods that count towards the budget |
| Discretionary Calorie Budget | the target, a percentage of calories eaten |
| Ultra-Processed Food (UPF) Percentage | calories from NOVA group 4 foods, shown to coaches as a separate figure |

Nothing a client reads says unhealthy, junk, bad, cheat or guilty. Tests check the card, the detail view and the WhatsApp replies for those words.

## How it works

1. A meal is logged as usual. For people with Food Quality on, the one AI call that already estimates nutrition also labels each food. No second call is made.
2. Once the meal is saved, `classifySavedMeal` applies the rules and stores one row in `food_quality_analyses`.
3. Every percentage is worked out from those rows when it's asked for. No totals are stored, so editing or deleting a meal is reflected at once.

If classifying fails, the meal is still saved. Its calories then show as not classified yet, never as zero.

### The sums

- **Percentage** = discretionary calories ÷ all calories eaten in the period. Daily percentages are never averaged.
- **Planning budget** = target × the daily calorie goal. It's shown apart from the percentage, and nobody is told to use it up.
- **Unknown calories** belong to neither side. While there are any, the percentage is shown as a range.
- **A target that changed partway through a period** is weighted by the calories eaten under each one. Earlier periods keep their earlier target.
- **Discretionary plus unknown calories** can't exceed the meal's calories. The code and the database both enforce it.

### Status

| Status | When |
|---|---|
| Within, at or above target | the percentage, and everything it could still turn out to be, is on one side of the target |
| Needs review | unsettled foods could move it across the target |
| Insufficient data | too few days logged (1 for today, 3 of 7, 8 of 30, otherwise 30% of the days), or under half the calories classified |

Days with nothing logged are gaps. They never count as good days.

## Classification rules

**Tistra Food Quality Framework v1.** Each food gets two separate answers:

- **NOVA group:** how processed it is.
- **Category:** whether it counts. Whole food, traditional preparation, nutritious processed food, discretionary, or not classified yet. A meal or dish with both kinds is partly discretionary.

Processing alone never makes a food count. Whey protein is NOVA 4 and counts nothing. Homemade cake isn't NOVA 4 and counts in full.

What decides, strongest first:

1. a correction to this meal
2. a rule saved for this food, for this person
3. their answer to the question about it
4. the reference foods and ambiguity rules
5. the AI's label, for foods the rules don't know

Otherwise the food stays unknown. Nobody's target has any effect on classification.

Foods whose name doesn't settle it (pizza, burgers, yoghurt, coffee, tea, lassi, cereal, snack bars and others) have a rule listing the evidence that does, plus one short question. It's asked only if the answer could move the day by 100 kcal, or 5% of the calorie goal if that's less. There's at most one question per meal and it can be ignored. After the same answer twice for the same food, it's remembered for that person and no longer asked.

Each stored meal keeps the framework version it was classified under. Changing the rules doesn't change past results.

### Where to change things

| To change | Edit |
|---|---|
| Presets, default target, thresholds, question limits, wording of "what counts" | `packages/dashboard-core/src/food-quality/framework.ts` |
| Which foods count | `reference-foods.ts` in the same folder |
| Ambiguous foods and their questions | `ambiguities.ts` in the same folder |
| The AI's instructions | the Food Quality section in `src/lib/ai/food-analyzer.ts` |

If a change would alter results, raise `FOOD_QUALITY_FRAMEWORK_VERSION` and add the food to `src/__tests__/food-quality-dataset.ts`.

## Who can do what

| | Change the target | Switch on or off | Lock it | Correct foods | Mark checked |
|---|---|---|---|---|---|
| Tracking yourself | yes | yes | | yes | |
| Family caregiver, and the person they track | yes | yes | | yes | |
| Coach, own clients only | yes | yes | yes | yes | yes |
| Coach's client | only if unlocked | no | no | yes | no |

- A coach's target starts locked.
- A coach can set a default for new clients, and can change several clients at once.
- Every target is kept with its dates and who set it. Every correction is kept with the original, who changed it, when and why.
- Switching it off keeps the history.
- Meals hidden by "Pause sharing" are left out of what a coach or caregiver sees.

## WhatsApp

- A meal reply adds one line when the meal has 50 or more discretionary kcal, and at most one question. A reply can answer it for 12 hours.
- People can ask things like "How many discretionary calories did I have today?" or "Why did this count?", and say "This was homemade."
- It only ever replies. It sends no messages of its own.
- None of these answers use AI.

## Code and data

| | |
|---|---|
| Rules and sums, no I/O | `packages/dashboard-core/src/food-quality/` |
| Reading, writing and permissions | `src/lib/food-quality/` |
| Web entry point | `src/app/actions/food-quality.ts` |
| App entry point | the `fq-*` operations in `src/app/api/mobile/guidance/[...op]/route.ts` |
| Web screens | `src/components/food-quality/` |
| App screens | `apps/mobile/src/components/food-quality/` |

Migration `0072_food_quality.sql` adds five tables and changes none: `food_quality_goals`, `food_quality_coach_defaults`, `food_quality_analyses`, `food_quality_overrides` and `food_quality_food_rules`. Only the server can read them, after its own permission checks.

## Turning it on

1. Apply `supabase/migrations/0072_food_quality.sql` in the Supabase SQL editor. To check it on a throwaway database first, run `scripts/food-quality/verify-migration.sh`.
2. Merge. With the flag unset, nothing changes for anyone. The one thing that still runs is a lookup of the coach's default target when a client is added, which finds nothing and is ignored if it fails. So merging before step 1 is safe too.
3. Set `FOOD_QUALITY_ENABLED` on the `nutriai-web` Worker. `beta` is accounts on the billing whitelist and the people they track. `true` is everyone. The mobile API needs no setting because it passes these requests to the web app.
4. Publish an app update. It contains no new native code.
5. Open it for one test client and check their week loads. It's the first time the meal query that joins classifications runs on the real database.

Switching it on for someone classifies their last 30 days from foods already stored, with no AI cost. For older meals:

```bash
npx tsx scripts/food-quality/backfill-food-quality.ts --contact <id> --days 90
```

This only reports what it would do. Add `--write` to store the results. It covers up to 180 days and 1,000 meals per run.

**To switch it off,** unset `FOOD_QUALITY_ENABLED`. The data stays.

## Conflicts with what was already there

- **The Food Balance Score's processed-food check is cruder.** It matches keywords, so every pizza and burger is ultra-processed, homemade or not. The two can disagree about the same meal. It's left as it is. See [the proposal](FOOD_BALANCE_FOOD_QUALITY_PROPOSAL.md).
- **The weekly WhatsApp summary is paused** as a product decision, so weekly figures come only when asked for.
- **The brief's `food_quality` object** is stored as columns and a component list in `food_quality_analyses`, so the database can enforce the sums.
- **The repo has no analytics service,** so no usage events are sent.

## Limitations

- Results are only as good as the logged foods and portions. Shares within a dish, such as the sausage on a pizza, are estimates.
- "This was homemade" changes how a meal counts, not its calories.
- The AI labels add some output to the existing call for people who have this on. That cost hasn't been measured on real traffic, and neither has the labels' accuracy on real photos.
- The thresholds and the food list are product choices. A dietitian hasn't reviewed them.
- The screens were checked with sample data, on the web at phone and desktop widths and in the iPhone simulator. They haven't been checked on Android, on a small phone, with a screen reader or with a real account.

## Acceptance criteria

Test files are in `src/__tests__/`. The names below leave out the `food-quality-` prefix.

| # | Checked by |
|---|---|
| 1–4, 19 | `server`: setting a target |
| 5 | `framework`: the classifier takes no target |
| 6, 20, 21 | `calculate`: percentages, targets over time |
| 7–13 | `framework` and the dataset |
| 14 | `calculate`, `server`: follows an edit. The migration check covers deletion |
| 15 | `server`: once however often the message is delivered |
| 16 | `calculate`: a missing day isn't a clean day |
| 17 | `calculate`, `framework`, and a database constraint |
| 18 | `server`, `analyzer`, `whatsapp-meal-flow` |
| 22 | `server`: corrections |
| 23 | the full test suite, and `food-balance-food-quality` |
| 24 | by hand with sample data, as listed under Limitations |
| 25 | `calculate`, `server`: history kept when switched off |
