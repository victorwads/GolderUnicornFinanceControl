import type SemanticVectorsRepository from '../../../data/repositories/SemanticVectorsRepository';
import type { StoredVector } from '../../../data/repositories/SemanticVectorsRepository';

export interface RankableDocument {
  id: string;
  text: string;
}

export type EmbeddingRole = 'query' | 'document';

export type ModelStatus =
  | { state: 'idle' }
  | { state: 'loading'; loadedBytes: number; totalBytes: number }
  | { state: 'ready'; loadMs: number }
  /** Final for this session. 'gpu-lost': it was working and the graphics device failed. */
  | { state: 'failed'; error: Error; reason: 'gpu-lost' | 'error' };

export interface Embedder {
  /** Identifies the vector space. Vectors with different ids are never mixed. */
  readonly modelId: string;
  readonly status: ModelStatus;
  /** Calls the listener on every status change; returns the unsubscribe function. */
  subscribe(listener: (status: ModelStatus) => void): () => void;
  /** Downloads (first time) and starts the model. Rejects when that fails, and does not try again. */
  load(): Promise<void>;
  /** Returns one L2-normalized vector per text. Rejects when the model is unavailable. */
  embed(texts: string[], role: EmbeddingRole): Promise<Float32Array[]>;
  /** Releases the worker and rejects pending calls. */
  dispose(): void;
}

export type { StoredVector };

/** What the engine needs from SemanticVectorsRepository. */
export type VectorStore = Pick<SemanticVectorsRepository, 'load' | 'save' | 'remove' | 'pruneOtherModels' | 'destroy' | 'close'>;

export interface SyncReport {
  /** 'degraded': some documents have no vector yet and rank by text only. */
  status: 'complete' | 'degraded';
  total: number;
  embedded: number;
  reused: number;
  removed: number;
  missing: number;
  error?: Error;
}

export interface SyncProgress {
  done: number;
  total: number;
}

export interface SemanticSearchState {
  model: ModelStatus;
  paused: boolean;
  /** Documents that have an up-to-date vector, and how many should have one. */
  indexed: number;
  total: number;
  /** Part of the history is not on this device, so the search does not cover it. */
  isPartial: boolean;
}
