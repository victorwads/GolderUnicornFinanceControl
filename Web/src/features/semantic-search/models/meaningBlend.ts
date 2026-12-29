/**
 * A clear match by meaning passes the records that share only half of the words of the
 * query, but never one that has them all.
 */
const MIN_MEANING_SCORE = 0.5;
const MAX_MEANING_SCORE = 0.75;
const MAX_MEANING_MATCHES = 10;

export interface TextMatch<C> {
  item: C;
  score: number;
}

export interface BlendedMatch<C> extends TextMatch<C> {
  /** Score of the words alone; 0 when only the meaning matched. */
  textScore: number;
  matchedBy: 'text' | 'meaning';
}

export function wordMatches<C>(textMatches: TextMatch<C>[]): BlendedMatch<C>[] {
  return textMatches.map(({ item, score }) => ({ item, score, textScore: score, matchedBy: 'text' }));
}

/**
 * Adds the candidates related to the query by meaning. Word matches keep their scores,
 * so ties between them stay visible to the caller.
 * @param relevanceOf 0..1, where 0 means unrelated or without a vector.
 */
export function blendMeaning<C extends { id: string }>(
  textMatches: TextMatch<C>[],
  candidates: C[],
  relevanceOf: (id: string) => number,
): BlendedMatch<C>[] {
  const found = new Set(textMatches.map(({ item }) => item.id));
  const byMeaning = candidates
    .filter(({ id }) => !found.has(id))
    .map((item) => ({ item, relevance: relevanceOf(item.id) }))
    .filter(({ relevance }) => relevance > 0)
    .map(({ item, relevance }): BlendedMatch<C> => ({
      item,
      score: MIN_MEANING_SCORE + relevance * (MAX_MEANING_SCORE - MIN_MEANING_SCORE),
      textScore: 0,
      matchedBy: 'meaning',
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_MEANING_MATCHES);
  return [...wordMatches(textMatches), ...byMeaning].sort((a, b) => b.score - a.score);
}
