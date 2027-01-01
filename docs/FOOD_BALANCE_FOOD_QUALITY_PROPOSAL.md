# Proposal: use Food Quality in the Food Balance Score

**Status:** not decided, and switched off. The score is unchanged at version 1.1.0.

## The score today

Food Foundation is 60% of the score and Goal Alignment is 40%. Food Foundation has five parts:

| Part | Weight |
|---|---|
| Macro and fibre balance | 25% |
| Minimally processed food | 25% |
| Fruit and vegetables | 20% |
| Food diversity | 20% |
| Home-prepared meals | 10% |

Minimally processed food is `100 − 1.5 × the percentage of meals that are ultra-processed`. Each meal is a yes or no, decided by keywords in its food names. A homemade pizza is a yes. A large home-cooked meal with a packet of chips is a yes for the whole meal.

The score has no added sugar, sodium or saturated fat part. Its only real overlap with Food Quality is this one.

## The change

For meals Food Quality has classified, use the share of the meal's calories that is discretionary in place of the yes or no. Keep the weight and the 1.5 multiplier. Meals it hasn't classified are scored as they are now.

| Meal | Counts today | Would count |
|---|---|---|
| Homemade Margherita | 100% | 0% |
| Dal, rice, vegetables and a small packet of chips | 100% | the chips' share |
| Whey shake | 0% | 0% |
| Homemade cake | 0% | 100% |

It replaces a signal and adds no part, so a food can't lose points twice here. If added sugar, sodium or saturated fat are ever scored, they'll overlap with discretionary calories and need the same care.

## What would change for people

- Scores would move with no change in eating. Homemade pizza and mixed meals go up. Homemade sweets go down.
- People with Food Quality on would be scored differently from people without it. That's the main argument against switching it on before everyone has it.
- The name "minimally processed food" and its suggestion would no longer describe what's measured.

## What's built

- `FOOD_QUALITY_INTEGRATION` in `packages/health-scoring/src/food-balance/constants.ts`, set to `"off"`. The other value is `"replace_processing"`.
- The dashboard routes and the mobile API pass each meal's share through when it's on. While it's off they read nothing extra.
- Tests showing the score is identical while it's off, and that a food counts once when it's on.
- Today's Focus isn't connected. It would need the same read.

## Before switching it on

1. Compare both versions on real meals and look at the largest moves.
2. Decide what to do about people without Food Quality.
3. Reword that part and its suggestion.
4. Raise `FOOD_BALANCE_SCORING_VERSION`. Scores are smoothed against the previous one, so also decide whether the first new score should be.
