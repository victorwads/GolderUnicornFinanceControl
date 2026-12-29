import { timeOf } from './HistoryIndex';
import type { CategorySuggestion } from './types';

export interface ReviewableTransaction {
  id: string;
  description: string;
  date?: Date;
  categoryId?: string;
  _deletedAt?: Date;
}

export type ReviewOutcome = 'confirmed' | 'changed' | 'skipped';

export interface ReviewDecision<T> {
  item: T;
  outcome: ReviewOutcome;
  /** Absent when the item was skipped: nothing is saved for it. */
  categoryId?: string;
}

export interface ReviewState<T> {
  /** Items still to be reviewed; the first one is on screen. */
  pending: T[];
  decisions: ReviewDecision<T>[];
}

export type ReviewAction = { type: 'confirm' } | { type: 'change'; categoryId: string } | { type: 'skip' };

/** Newest first. A category that no longer exists counts as no category. */
export function selectUncategorized<T extends ReviewableTransaction>(transactions: T[], activeCategoryIds: Set<string>): T[] {
  return transactions
    .filter((item) => !item._deletedAt && !activeCategoryIds.has(item.categoryId ?? ''))
    .sort((a, b) => timeOf(b) - timeOf(a) || a.id.localeCompare(b.id));
}

/**
 * The installments of a purchase are one decision. Keeps the order of the first of each group,
 * which is the newest; entries without a purchase are groups of one.
 */
export function groupByPurchase<T extends { installment?: { groupId: string } }>(items: T[]): T[][] {
  const groups = new Map<string | T, T[]>();
  for (const item of items) {
    const key = item.installment?.groupId ?? item;
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return [...groups.values()];
}

export function startReview<T>(items: T[]): ReviewState<T> {
  return { pending: [...items], decisions: [] };
}

/** What the action means for the item on screen, before anything is saved. */
export function resolveDecision<T>(
  state: ReviewState<T>, action: ReviewAction, suggestion: CategorySuggestion | null,
): ReviewDecision<T> {
  const [item] = state.pending;
  if (item === undefined) throw new Error('The review has no pending items');
  if (action.type === 'skip') return { item, outcome: 'skipped' };
  if (action.type === 'confirm') {
    if (!suggestion) throw new Error('There is no suggestion to confirm');
    return { item, outcome: 'confirmed', categoryId: suggestion.categoryId };
  }
  if (!action.categoryId) throw new Error('Choose a category or skip the item');
  const isSameAsSuggested = action.categoryId === suggestion?.categoryId;
  return { item, outcome: isSameAsSuggested ? 'confirmed' : 'changed', categoryId: action.categoryId };
}

/** Moves to the next item. Call it only after the decision was saved. */
export function advanceReview<T>(state: ReviewState<T>, decision: ReviewDecision<T>): ReviewState<T> {
  if (state.pending[0] !== decision.item) return state;
  return { pending: state.pending.slice(1), decisions: [...state.decisions, decision] };
}
