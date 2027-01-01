// Turning food names into something that can be compared.
//
// The same dish arrives as "Idlis", "idli (2 pcs)" and "Idli". Every name
// and every phrase in the rules goes through the same two functions, so a
// rough stem is fine: it only has to be the same on both sides.

function stem(word: string): string {
  if (word.length <= 3) return word;
  // "brownies" and "brownie", "fries" and "fry".
  if (word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (word.endsWith("ie")) return `${word.slice(0, -2)}y`;
  if (/(ch|sh|ss|x|z)es$/.test(word)) return word.slice(0, -2);
  if (word.endsWith("oes")) return word.slice(0, -2);
  if (word.endsWith("s") && !/(ss|us|is)$/.test(word)) return word.slice(0, -1);
  return word;
}

/** Spellings that mean the same thing, applied before stemming. */
const SPELLINGS: Array<[RegExp, string]> = [
  [/\byogh?o?urts?\b/g, "yoghurt"],
  [/\bfib(re|er)\b/g, "fibre"],
  [/\bflavou?r(ed)?\b/g, "flavoured"],
  [/\bdou?gh ?nuts?\b/g, "doughnut"],
  [/\bdonuts?\b/g, "doughnut"],
  [/\bwhole[ -]?grain\b/g, "wholegrain"],
  [/\bwhole[ -]?(wheat|meal)\b/g, "wholewheat"],
  [/\bhome[ -]?made\b/g, "homemade"],
  [/\bhome[ -]?cooked\b/g, "homemade"],
  [/\bcoca[ -]cola\b/g, "coke"],
  [/\bice[ -]?creams?\b/g, "icecream"],
  [/\bmilk ?shakes?\b/g, "milkshake"],
  [/\bpop ?corn\b/g, "popcorn"],
  [/\bstir[ -]fr(y|ied|ies)\b/g, "stirfry"],
  [/\bdeep[ -]fried\b/g, "deepfried"],
  [/\bhot ?dogs?\b/g, "hotdog"],
  [/\bcheese ?burgers?\b/g, "cheese burger"],
  [/\bham ?burgers?\b/g, "burger"],
  [/\bchap?pathis?\b|\bchapatt?is?\b/g, "chapati"],
  [/\bdh?osas?\b/g, "dosa"],
  [/\bidl(y|ys|ies)\b/g, "idli"],
  [/\bpakor(a|as|i|is)\b|\bpakod(a|as|i|is)\b/g, "pakora"],
  [/\bprat(h)?as?\b|\bparant?h?as?\b/g, "paratha"],
  [/\bdaal?h?\b/g, "dal"],
  [/\bwhiskey\b/g, "whisky"],
];

/** Lowercase words with accents, brackets and punctuation removed. */
export function foodTokens(text: string): string[] {
  let s = text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['’]/g, "");
  for (const [from, to] of SPELLINGS) s = s.replace(from, to);
  return s
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean)
    .map(stem);
}

/** The food's identity for saved rules and for matching corrections:
 * "2 Idlis" and "Idli (2 pcs)" are the same food. */
export function foodKey(name: string): string {
  const withoutCounts = foodTokens(name.replace(/\([^)]*\)/g, " ")).filter((t) => !/^\d+$/.test(t));
  return (withoutCounts.length ? withoutCounts : foodTokens(name)).join(" ");
}

/** Where `phrase` starts in `tokens`, or -1. Whole words only. */
export function findPhrase(tokens: string[], phrase: string[]): number {
  if (phrase.length === 0) return -1;
  outer: for (let i = tokens.length - phrase.length; i >= 0; i--) {
    for (let j = 0; j < phrase.length; j++) if (tokens[i + j] !== phrase[j]) continue outer;
    return i;
  }
  return -1;
}

export function containsAny(tokens: string[], phrases: string[][]): boolean {
  return phrases.some((p) => findPhrase(tokens, p) >= 0);
}

/** "Burger and fries" → ["Burger", "fries"]. Names, in the order given. */
export function splitFoodName(name: string): string[] {
  return name
    .replace(/\([^)]*\)/g, " ")
    .split(/\s*(?:,|\+|&|\/|\band\b|\bwith\b|\bw\/|\bplus\b)\s*/i)
    .map((p) => p.trim())
    .filter(Boolean);
}
