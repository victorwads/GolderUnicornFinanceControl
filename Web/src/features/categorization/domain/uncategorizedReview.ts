import type { CategorySuggestion } from './types';

export interface ReviewableTransaction {
  id: string;
  description: string;
  date: Date;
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

/** Newest first. isTransfer is asked because transfers keep a fixed category that is not the user's. */
export function selectUncategorized<T extends ReviewableTransaction>(transactions: T[], isTransfer: (item: T) => boolean): T[] {
  return transactions
    .filter((item) => !item.categoryId && !item._deletedAt && !isTransfer(item))
    .sort((a, b) => b.date.getTime() - a.date.getTime() || a.id.localeCompare(b.id));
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
