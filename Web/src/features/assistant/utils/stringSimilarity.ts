export interface RankedResult<T> {
  item: T;
  score: number;
}

/** Below this, what was found shares too little with the query to be shown. */
const MIN_SCORE = 0.3;
/** Bigram similarity from which two words count as the same word misspelled. */
const MIN_WORD_SIMILARITY = 0.6;

/**
 * Orders the provided items by similarity score, highest first.
 * Items without a relevant match are left out; ties keep the original order.
 */
export class Similarity<T> {
  constructor(private readonly selector: (item: T) => string) {}

  rank(query: string, items: T[], max?: number): RankedResult<T>[] {
    const words = toQueryWords(query);
    const ranked = items
      .map((item) => ({ item, score: scoreText(words, this.selector(item)) }))
      .filter(({ score }) => score >= MIN_SCORE)
      .sort((a, b) => b.score - a.score);

    return typeof max === "number" && max > 0 ? ranked.slice(0, max) : ranked;
  }
}

/** Words that link others and match almost anything, without accents: Portuguese, Spanish, French and English. */
const LINKING_WORDS = new Set((
  "a ao aos as com da das de do dos e em na nas no nos o os para por que um uma"
  + " al con del el en la las los un una y au aux des du et le les une the an and for in of on to my with"
).split(" "));

/** They count only when there is nothing else, as for a category called "Dos". */
function toQueryWords(query: string): string[] {
  const all = tokenize(query);
  const meaningful = all.filter((word) => !LINKING_WORDS.has(word));
  return meaningful.length ? meaningful : all;
}

function tokenize(input: string): string[] {
  return input
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** Share of the query found in the text, from 0 to 1. Longer texts are not penalized. */
function scoreText(query: string[], text: string): number {
  const words = tokenize(text);
  if (!query.length || !words.length) return 0;

  const joinedQuery = query.join("");
  const joinedText = words.join("");
  if (joinedQuery === joinedText) return 1;

  const matched = query.reduce((sum, word) => sum + Math.max(...words.map((other) => scoreWord(word, other))), 0);
  // Names typed with or without spaces, as "nu bank" for "Nubank"
  const joined = joinedQuery.length >= 4 && joinedText.includes(joinedQuery) ? 0.8 : 0;
  return Number(Math.max(matched / query.length, joined).toFixed(4));
}

function scoreWord(query: string, word: string): number {
  if (query === word) return 1;
  if (/^\d+$/.test(query) || /^\d+$/.test(word)) return 0;
  // Scripts written without spaces, as Chinese, match by containment
  if (/[^\p{Script=Latin}\p{N}]/u.test(query) && word.includes(query)) return 0.8;
  if (query.length >= 3 && word.startsWith(query)) return 0.8;
  if (query.length >= 4 && (word.includes(query) || (word.length >= 4 && query.startsWith(word)))) return 0.6;
  const similarity = wordSimilarity(query, word);
  return similarity >= MIN_WORD_SIMILARITY ? similarity * 0.8 : 0;
}

/** Dice coefficient of the letter pairs of both words. */
function wordSimilarity(a: string, b: string): number {
  const pairs = (word: string) => Array.from({ length: word.length - 1 }, (_, i) => word.slice(i, i + 2));
  if (a.length < 4 || b.length < 4) return 0;
  const remaining = pairs(b);
  const total = a.length + b.length - 2;
  let shared = 0;
  for (const pair of pairs(a)) {
    const index = remaining.indexOf(pair);
    if (index === -1) continue;
    remaining.splice(index, 1);
    shared += 1;
  }
  return (2 * shared) / total;
}
