import { describe, expect, it } from 'vitest';
import { advanceReview, resolveDecision, selectUncategorized, startReview } from './uncategorizedReview';

const tx = (id: string, day: number, extra = {}) => ({ id, description: id, date: new Date(2026, 0, day), ...extra });

it('selects only uncategorized transactions, newest first', () => {
  const items = [
    tx('old', 1), tx('new', 9), tx('categorized', 5, { categoryId: 'c1' }), tx('deleted', 6, { _deletedAt: new Date() }),
    tx('lost category', 7, { categoryId: 'removed' }), tx('undated', 8, { date: undefined }),
  ];
  expect(selectUncategorized(items, new Set(['c1'])).map(({ id }) => id)).toEqual(['new', 'lost category', 'old', 'undated']);
});

describe('review', () => {
  const state = startReview([tx('a', 3), tx('b', 2)]);

  it('advances once per item, even if the same decision arrives twice', () => {
    const decision = resolveDecision(state, { type: 'skip' }, null);
    const next = advanceReview(state, decision);
    expect(next.pending.map(({ id }) => id)).toEqual(['b']);
    expect(advanceReview(next, decision)).toBe(next);
    expect(() => resolveDecision(startReview([]), { type: 'skip' }, null)).toThrow('no pending');
  });
});
