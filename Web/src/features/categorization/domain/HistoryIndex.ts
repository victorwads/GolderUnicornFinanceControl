import { merchantTokens } from './normalizeDescription';
import type { CategorizedEntry, SuggestionInput } from './types';

export interface HistoryEvidence {
  /** Evidence per category id, 0..1. */
  scores: Map<string, number>;
  /** 0..1. High when the user already categorized this exact merchant, whatever the category was. */
  certainty: number;
  kind: 'exact' | 'similar' | 'none';
}

/** Transactions that share the same merchant words. */
export interface MerchantHistory {
  tokens: string[];
  /** Newest first. */
  entries: CategorizedEntry[];
}

/** Each older transaction counts 70% of the next one, so two corrections outweigh a long wrong history. */
const RECENCY_DECAY = 0.7;
const MAX_ENTRIES_PER_MERCHANT = 12;
const OPPOSITE_DIRECTION_WEIGHT = 0.25;
const DIFFERENT_AMOUNT_WEIGHT = 0.7;
const AMOUNT_TOLERANCE = 0.1;
/** Weight at which the evidence reaches half of its strength. */
const EXACT_HALF_WEIGHT = 0.25;
const SIMILAR_HALF_WEIGHT = 0.1;
const MIN_SIMILARITY = 0.5;
const MAX_SIMILAR_CONFIDENCE = 0.9;

/** Some imported transactions have no date; they count as the oldest. */
export function timeOf({ date }: { date?: Date }): number {
  return date?.getTime() || 0;
}

export function merchantKey(tokens: string[]): string {
  return [...new Set(tokens)].sort().join(' ');
}

function entryWeight(entry: CategorizedEntry, position: number, input: SuggestionInput): number {
  let weight = RECENCY_DECAY ** position;
  if (entry.direction && input.direction && entry.direction !== input.direction) weight *= OPPOSITE_DIRECTION_WEIGHT;
  if (entry.amount && input.amount) {
    const known = Math.abs(entry.amount);
    if (Math.abs(known - Math.abs(input.amount)) > known * AMOUNT_TOLERANCE) weight *= DIFFERENT_AMOUNT_WEIGHT;
  }
  return weight;
}

export class HistoryIndex {
  private readonly merchants = new Map<string, MerchantHistory>();
  private readonly keysByToken = new Map<string, Set<string>>();

  constructor(entries: CategorizedEntry[]) {
    [...entries].sort((a, b) => timeOf(a) - timeOf(b)).forEach((entry) => this.add(entry));
  }

  /** The added entry counts as the most recent decision. */
  add(entry: CategorizedEntry): MerchantHistory | undefined {
    const tokens = merchantTokens(entry.description);
    if (!tokens.length) return undefined;
    const key = merchantKey(tokens);
    let merchant = this.merchants.get(key);
    if (!merchant) {
      merchant = { tokens, entries: [] };
      this.merchants.set(key, merchant);
      for (const token of new Set(tokens)) {
        const keys = this.keysByToken.get(token) ?? new Set();
        keys.add(key);
        this.keysByToken.set(token, keys);
      }
    }
    merchant.entries = [entry, ...merchant.entries.filter(({ id }) => id !== entry.id)].slice(0, MAX_ENTRIES_PER_MERCHANT);
    return merchant;
  }

  all(): Iterable<MerchantHistory> {
    return this.merchants.values();
  }

  find(tokens: string[], input: SuggestionInput): HistoryEvidence {
    const exact = this.weigh(this.merchants.get(merchantKey(tokens)), input);
    if (exact.total > 0) return this.toEvidence('exact', exact.byCategory, exact.total, EXACT_HALF_WEIGHT, 1);
    return this.findSimilar(tokens, input);
  }

  private findSimilar(tokens: string[], input: SuggestionInput): HistoryEvidence {
    const unique = [...new Set(tokens)];
    const candidates = new Set(unique.flatMap((token) => [...(this.keysByToken.get(token) ?? [])]));
    const byCategory = new Map<string, number>();
    let total = 0;
    let closest = 0;
    for (const key of candidates) {
      const merchant = this.merchants.get(key)!;
      const similarity = this.similarity(unique, [...new Set(merchant.tokens)]);
      if (similarity < MIN_SIMILARITY) continue;
      const votes = this.weigh(merchant, input);
      if (!votes.total) continue;
      closest = Math.max(closest, similarity);
      // One vote per merchant: a frequent merchant must not decide for its neighbours.
      for (const [categoryId, weight] of votes.byCategory) {
        const vote = (similarity ** 2 * weight) / votes.total;
        byCategory.set(categoryId, (byCategory.get(categoryId) ?? 0) + vote);
        total += vote;
      }
    }
    return this.toEvidence('similar', byCategory, total, SIMILAR_HALF_WEIGHT, closest * MAX_SIMILAR_CONFIDENCE);
  }

  private weigh(merchant: MerchantHistory | undefined, input: SuggestionInput) {
    const byCategory = new Map<string, number>();
    let total = 0;
    merchant?.entries
      .filter(({ id }) => !input.transactionId || id !== input.transactionId)
      .forEach((entry, position) => {
        const weight = entryWeight(entry, position, input);
        byCategory.set(entry.categoryId, (byCategory.get(entry.categoryId) ?? 0) + weight);
        total += weight;
      });
    return { byCategory, total };
  }

  private toEvidence(
    kind: 'exact' | 'similar', byCategory: Map<string, number>, total: number, halfWeight: number, ceiling: number,
  ): HistoryEvidence {
    if (!total) return { scores: new Map(), certainty: 0, kind: 'none' };
    const strength = (total / (total + halfWeight)) * ceiling;
    const scores = new Map([...byCategory].map(([id, weight]) => [id, (weight / total) * strength]));
    return { scores, certainty: kind === 'exact' ? strength : 0, kind };
  }

  /** Cosine over the words, where words used by few merchants weigh more. */
  private similarity(a: string[], b: string[]): number {
    const weight = (token: string) => Math.log(1 + (this.merchants.size + 1) / ((this.keysByToken.get(token)?.size ?? 0) + 0.5)) ** 2;
    const sum = (tokens: string[]) => tokens.reduce((acc, token) => acc + weight(token), 0);
    return sum(a.filter((token) => b.includes(token))) / Math.sqrt(sum(a) * sum(b));
  }
}
