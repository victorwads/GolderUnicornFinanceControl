import { describe, expect, it } from 'vitest';
import type { CategorySuggestion } from './types';
import { advanceReview, resolveDecision, selectUncategorized, startReview } from './uncategorizedReview';

const tx = (id: string, day: number, extra = {}) => ({ id, description: id, date: new Date(2026, 0, day), ...extra });
const suggestion = { categoryId: 'c1', confidence: 0.9 } as CategorySuggestion;

it('selects only uncategorized transactions, newest first', () => {
  const items = [
    tx('old', 1), tx('new', 9), tx('categorized', 5, { categoryId: 'c1' }), tx('deleted', 6, { _deletedAt: new Date() }),
    tx('lost category', 7, { categoryId: 'removed' }), tx('undated', 8, { date: undefined }),
  ];
  expect(selectUncategorized(items, new Set(['c1'])).map(({ id }) => id)).toEqual(['new', 'lost category', 'old', 'undated']);
});

describe('review', () => {
  const state = startReview([tx('a', 3), tx('b', 2)]);

  it('confirms, changes and skips', () => {
    expect(resolveDecision(state, { type: 'confirm' }, suggestion)).toMatchObject({ outcome: 'confirmed', categoryId: 'c1' });
    expect(resolveDecision(state, { type: 'change', categoryId: 'c2' }, suggestion)).toMatchObject({ outcome: 'changed', categoryId: 'c2' });
    expect(resolveDecision(state, { type: 'change', categoryId: 'c1' }, suggestion).outcome).toBe('confirmed');
    expect(resolveDecision(state, { type: 'skip' }, suggestion)).toEqual({ item: state.pending[0], outcome: 'skipped' });
  });

  it('refuses to confirm without a suggestion', () => {
    expect(() => resolveDecision(state, { type: 'confirm' }, null)).toThrow('no suggestion');
  });

  it('advances once per item, even if the same decision arrives twice', () => {
    const decision = resolveDecision(state, { type: 'skip' }, null);
    const next = advanceReview(state, decision);
    expect(next.pending.map(({ id }) => id)).toEqual(['b']);
    expect(advanceReview(next, decision)).toBe(next);
    expect(() => resolveDecision(startReview([]), { type: 'skip' }, null)).toThrow('no pending');
  });
});
