export type TransactionDirection = 'income' | 'expense';

/** The part of the Category model the engine needs. */
export interface CategoryInfo {
  id: string;
  name: string;
  parentId?: string;
  _deletedAt?: Date;
}

/** A transaction the user already categorized. Corrections arrive here because they change the transaction. */
export interface CategorizedEntry {
  id: string;
  description: string;
  categoryId: string;
  date?: Date;
  amount?: number;
  direction?: TransactionDirection;
}

export interface SuggestionInput {
  description: string;
  amount?: number;
  direction?: TransactionDirection;
  /** Transaction being edited, so that it is not used as evidence for itself. */
  transactionId?: string;
}

export type ReasonCode = 'user_history' | 'similar_history' | 'merchant_rule' | 'learned_rule' | 'semantic_match';

export interface CategoryCandidate {
  categoryId: string;
  /** 0..1. A heuristic strength, not a calibrated probability. */
  confidence: number;
  reasonCodes: ReasonCode[];
}

export interface CategorySuggestion extends CategoryCandidate {
  /** Confident enough, and far enough from the runner-up, to fill the field without asking. */
  shouldAutoFill: boolean;
  /** Best candidates first; the first one is the suggestion itself. */
  topCandidates: CategoryCandidate[];
}

export interface CategoryProfile {
  id: string;
  /** Category path plus a few descriptions the user filed under it. */
  text: string;
}

/** Optional source of meaning-based evidence, usually backed by an embedding model. */
export interface SemanticCategoryScorer {
  /** Evidence per category id, 0..1. Rejects when the model is unavailable or the signal aborts. */
  score(text: string, profiles: CategoryProfile[], signal?: AbortSignal): Promise<Map<string, number>>;
}
