/** The view defines what a deletion looks like; this adds what only the feature needs. */
import type { BlockedDeletion, DeletionKind, ReadyDeletion } from "@layouts/transactions/DeleteRecord";

export type {
  BlockReason, DeletionKind, DeletionOption, DeletionScope, LinkCount, LinkedKind,
} from "@layouts/transactions/DeleteRecord";

/** Entries come back with one tap; accounts, cards and categories are only deleted when nothing uses them. */
export const UNDOABLE_KINDS: DeletionKind[] = ["accountEntry", "cardEntry", "transfer", "recurrence"];

export type DeletionPlan =
  | BlockedDeletion
  /** `fingerprint`: what the person is confirming; a different value means it changed meanwhile. */
  | (ReadyDeletion & { fingerprint: string });
