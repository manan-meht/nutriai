import { findAmbiguity, NOT_SURE_OPTION } from "./ambiguities";
import { findPhrase, foodTokens } from "./names";
import { PREPARATION_CUES } from "./reference-foods";
import type { FoodQualityQuestion } from "./types";

// Reading a typed reply. WhatsApp has no buttons here, so an answer arrives
// as "2", "Local restaurant" or "This was homemade." All of these are
// deliberately strict: anything with other words in it is left for the meal
// logger, because mistaking a new meal for an answer would lose the meal.

const FILLER = new Set(
  foodTokens("this that it its was were is are the a an my our i had made by at from in of for one yes actually just only oh ok okay sorry please mostly all sure food meal dish")
);

/** What's left of the message once the filler, the food's own name and the
 * phrases in `cues` are taken out. */
function leftOver(tokens: string[], names: string[], cues: string[][]): string[] {
  let rest = [...tokens];
  for (const cue of [...cues].sort((a, b) => b.length - a.length)) {
    for (let at = findPhrase(rest, cue); at >= 0; at = findPhrase(rest, cue)) rest.splice(at, cue.length);
  }
  const known = new Set(names.flatMap(foodTokens));
  rest = rest.filter((t) => !FILLER.has(t) && !known.has(t));
  return rest;
}

const PREPARATION_PHRASES = Object.entries(PREPARATION_CUES).map(([id, phrases]) => ({ id, phrases: phrases.map(foodTokens) }));

/** The id of the option a reply chooses, or null if it isn't plainly an
 * answer. */
export function readAnswer(question: FoodQualityQuestion, text: string): string | null {
  const trimmed = text.trim().replace(/[.!\s]+$/, "");
  const number = trimmed.match(/^(?:option\s*)?\(?(\d)\)?$/i);
  if (number) return question.options[Number(number[1]) - 1]?.id ?? null;
  const tokens = foodTokens(trimmed);
  if (tokens.length === 0) return null;
  const same = (label: string) => foodTokens(label).join(" ") === tokens.join(" ");
  const exact = question.options.find((o) => same(o.label));
  if (exact) return exact.id;
  if (/^(i )?(do ?n.?t know|not sure|no idea|unsure)$/i.test(trimmed)) return question.options.some((o) => o.id === NOT_SURE_OPTION.id) ? NOT_SURE_OPTION.id : null;

  const rule = findAmbiguity(question.id);
  if (!rule) return null;
  const chosen = rule.options.filter((o) => {
    if (!question.options.some((q) => q.id === o.id)) return false;
    const cues = [
      foodTokens(o.label),
      ...o.cues.map(foodTokens),
      ...(o.preparation ?? []).flatMap((prep) => PREPARATION_PHRASES.find((x) => x.id === prep)?.phrases ?? []),
    ].filter((c) => c.length > 0);
    return cues.some((c) => findPhrase(tokens, c) >= 0) && leftOver(tokens, [question.foodName, rule.id], cues).length === 0;
  });
  return chosen.length === 1 ? chosen[0].id : null;
}

/** Whether the message only says how the meal was made ("This was
 * homemade."), with nothing else in it. */
export function isPreparationRemark(text: string, foodNames: string[]): boolean {
  const tokens = foodTokens(text);
  const cues = PREPARATION_PHRASES.flatMap((p) => p.phrases);
  return cues.some((c) => findPhrase(tokens, c) >= 0) && leftOver(tokens, foodNames, cues).length === 0;
}

export type FoodQualityQuery = { kind: "amount"; period: "today" | "week" | "month" } | { kind: "target" } | { kind: "sources" } | { kind: "why" } | { kind: "change" };

const TOPIC = /\b(discretionary|junk( |-)?food|food quality|ultra( |-)?processed|upf|processed food)\b/;

/** A question about Food Quality, or null. */
export function readFoodQualityQuery(text: string): FoodQualityQuery | null {
  const t = text.toLowerCase().replace(/[’]/g, "'").replace(/\s+/g, " ").trim();
  // A question or request about it is short; a description of a meal that
  // happens to say "junk food" shouldn't land here.
  if (t.length > 140) return null;
  if (/^(please )?(can you |could you |i want to )?(change|correct|fix|edit) (this|that|the|my) (food quality )?classification\b/.test(t)) return { kind: "change" };
  if (/^why\b/.test(t) && (TOPIC.test(t) || /\bclassif(y|ied)\b/.test(t))) return { kind: "why" };
  const asks = /\?$|^(how|what|what's|whats|am|are|is|did|show|tell|where)\b/.test(t);
  if (!asks) return null;
  if (TOPIC.test(t) && /\b(source|sources|contribut\w*|coming from|come from|biggest|mostly)\b/.test(t)) return { kind: "sources" };
  if (/\b(within|under|over|above|below|meeting|on track)\b.*\b(target|budget|goal)\b/.test(t) && (TOPIC.test(t) || /^am i (within|under|over|above|below) (my |the )?(target|budget)\??$/.test(t))) return { kind: "target" };
  if (TOPIC.test(t) && /\b(target|budget|goal)\b/.test(t)) return { kind: "target" };
  if (TOPIC.test(t) && /\b(how much|how many|what|show|percentage|percent|eaten|consumed|had|today|week|month|calories)\b/.test(t)) {
    return { kind: "amount", period: /\btoday\b/.test(t) ? "today" : /\b(month|30 days)\b/.test(t) ? "month" : "week" };
  }
  return null;
}
