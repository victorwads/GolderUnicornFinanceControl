export interface RankableDocument {
  id: string;
  text: string;
}

export interface RankedHit {
  id: string;
  /** Fused score in 0..1; comparable only inside one result list. */
  score: number;
  /** Text match strength in 0..1; 0 when no word matched. */
  textScore: number;
  /** Cosine similarity; null when the document or the query has no vector. */
  vectorScore: number | null;
}

export interface HybridRankingInput {
  query: string;
  documents: Iterable<RankableDocument>;
  queryVector?: Float32Array | null;
  vectorOf?: (id: string) => Float32Array | undefined;
  limit?: number;
  /** Share of the final score that comes from vectors, 0..1. */
  vectorWeight?: number;
  /** Documents with no text match and a cosine below this value are dropped. */
  minVectorScore?: number;
}

export const DEFAULT_VECTOR_WEIGHT = 0.5;

const STOPWORDS = new Set(
  ('a ao aos as com da das de do dos e em na nas no nos o os ou para pra por que um uma uns umas meu minha meus minhas'
    + ' me eu quanto quais qual foi').split(' '),
);

/** "R$ 1.234,50" and "1234.5" become the same token. */
function canonicalNumber(raw: string): string {
  const decimal = /[.,](\d{1,2})$/.exec(raw);
  const integer = (decimal ? raw.slice(0, decimal.index) : raw).replace(/[.,]/g, '');
  const value = Number(decimal ? integer + '.' + decimal[1] : integer);
  return Number.isSafeInteger(Math.trunc(value)) ? String(value) : raw;
}

export function tokenize(text: string): string[] {
  const normalized = text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
  const tokens = normalized.match(/\d+(?:[.,]\d+)*|[\p{L}]+/gu) ?? [];
  return tokens.map((token) => (/^\d/.test(token) ? canonicalNumber(token) : token));
}

function queryTokens(query: string): string[] {
  const all = [...new Set(tokenize(query))];
  const meaningful = all.filter((token) => !STOPWORDS.has(token));
  return meaningful.length ? meaningful : all;
}

/** True when one insertion, deletion, substitution or adjacent swap turns a into b. */
function isOneEditApart(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const restA = a.slice(start, endA);
  const restB = b.slice(start, endB);
  if (restA.length <= 1 && restB.length <= 1) return true;
  return restA.length === 2 && restB.length === 2 && restA[0] === restB[1] && restA[1] === restB[0];
}

function tokenMatch(query: string, token: string): number {
  if (query === token) return 1;
  if (/^\d/.test(query) || /^\d/.test(token)) return 0;
  if (query.length >= 3 && token.startsWith(query)) return 0.8;
  if (query.length >= 5 && token.length >= 5) {
    if (token.includes(query) || query.startsWith(token)) return 0.6;
    if (isOneEditApart(query, token)) return 0.6;
  }
  return 0;
}

/** Fraction of the query matched per document, weighted so that rarer words count more. */
function scoreText(query: string, documents: RankableDocument[]): number[] {
  const wanted = queryTokens(query);
  if (!wanted.length) return documents.map(() => 0);

  const tokensByDocument = documents.map((document) => new Set(tokenize(document.text)));
  const matches = wanted.map((word) => tokensByDocument.map((tokens) => {
    let best = 0;
    for (const token of tokens) {
      best = Math.max(best, tokenMatch(word, token));
      if (best === 1) break;
    }
    return best;
  }));
  const weights = matches.map((column) => {
    const frequency = column.reduce((count, value) => count + (value > 0 ? 1 : 0), 0);
    return Math.log(1 + (documents.length - frequency + 0.5) / (frequency + 0.5));
  });
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0) || 1;

  return documents.map((_, index) =>
    matches.reduce((sum, column, word) => sum + column[index] * weights[word], 0) / totalWeight);
}

/** Both vectors must be L2-normalized, which every Embedder guarantees. */
export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) return 0;
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += a[i] * b[i];
  return sum;
}

/**
 * Ranks by text and, when a query vector is available, by meaning as well.
 * Cosines are rescaled inside the candidate set because their useful range
 * differs a lot between models (E5 rarely goes below 0.7).
 */
export function rankHybrid(input: HybridRankingInput): RankedHit[] {
  const { query, queryVector, vectorOf, limit = 10, minVectorScore = -1 } = input;
  const vectorWeight = Math.min(1, Math.max(0, input.vectorWeight ?? DEFAULT_VECTOR_WEIGHT));
  if (!query.trim()) return [];

  const documents = [...input.documents];
  const textScores = scoreText(query, documents);
  const cosines = documents.map((document) => {
    const vector = queryVector ? vectorOf?.(document.id) : undefined;
    return queryVector && vector && vector.length === queryVector.length ? cosineSimilarity(queryVector, vector) : null;
  });
  let lowest = Infinity;
  let highest = -Infinity;
  for (const value of cosines) {
    if (value === null) continue;
    lowest = Math.min(lowest, value);
    highest = Math.max(highest, value);
  }
  const hasVectors = highest > -Infinity;
  const range = highest - lowest;

  return documents
    .map((document, index): RankedHit => {
      const cosine = cosines[index];
      const scaled = cosine === null ? 0 : range > 1e-6 ? (cosine - lowest) / range : Math.max(0, cosine);
      return {
        id: document.id,
        textScore: textScores[index],
        vectorScore: cosine,
        score: hasVectors ? (1 - vectorWeight) * textScores[index] + vectorWeight * scaled : textScores[index],
      };
    })
    .filter((hit) => hit.score > 0 && (hit.textScore > 0 || (hit.vectorScore !== null && hit.vectorScore >= minVectorScore)))
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, Math.max(0, limit));
}
