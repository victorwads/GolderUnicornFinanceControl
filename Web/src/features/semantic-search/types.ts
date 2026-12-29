import type { RankableDocument, RankedHit } from './hybridRanking';

export type { RankableDocument, RankedHit } from './hybridRanking';

export type EmbeddingRole = 'query' | 'document';
export type EmbeddingDevice = 'webgpu' | 'wasm';

export interface EmbeddingModelConfig {
  /** Hugging Face repository. */
  repo: string;
  /** Pinned commit, so the weights and the vectors cannot change silently. */
  revision: string;
  /** Transformers.js dtype; it selects which ONNX file is downloaded. */
  dtype: 'fp32' | 'fp16' | 'q8' | 'q4';
  pooling: 'mean' | 'cls';
  dimensions: number;
  /** Size of the model, tokenizer and config files, to show before the download. */
  downloadBytes: number;
  /** Cosine below which a match without shared words is treated as noise. */
  minVectorScore: number;
  /** Text the model was trained to expect before queries and documents. */
  queryPrefix?: string;
  documentPrefix?: string;
}

export type ModelStatus =
  | { state: 'idle'; totalBytes: number }
  | { state: 'loading'; loadedBytes: number; totalBytes: number }
  | { state: 'ready'; device: EmbeddingDevice; loadMs: number; /** Why WebGPU was not used, when it was tried. */ webgpuError?: string }
  | { state: 'failed'; error: Error };

export interface Embedder {
  /** Identifies the vector space. Vectors with different ids are never mixed. */
  readonly modelId: string;
  /** Cosine below which a match without shared words is treated as noise. */
  readonly minVectorScore?: number;
  readonly status: ModelStatus;
  /** Calls the listener on every status change; returns the unsubscribe function. */
  subscribe(listener: (status: ModelStatus) => void): () => void;
  /** Downloads (first time) and starts the model. Rejects when that fails. */
  load(): Promise<void>;
  /** Returns one L2-normalized vector per text. Rejects when the model is unavailable. */
  embed(texts: string[], role: EmbeddingRole): Promise<Float32Array[]>;
  /** Releases the worker and rejects pending calls. */
  dispose(): void;
}

export interface StoredVector {
  namespace: string;
  id: string;
  hash: string;
  vector: Float32Array;
}

export interface VectorStore {
  /** Vectors of one namespace written by the given model. */
  load(namespace: string, modelId: string): Promise<StoredVector[]>;
  save(modelId: string, vectors: StoredVector[]): Promise<void>;
  remove(namespace: string, ids: string[]): Promise<void>;
  /** Deletes vectors written by any other model. */
  pruneOtherModels(modelId: string): Promise<void>;
  /** Deletes everything and closes the store for good. */
  destroy(): Promise<void>;
  close(): void;
}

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

export interface SearchOptions {
  limit?: number;
  /** How long to wait for the query vector before answering with text only. */
  timeoutMs?: number;
  vectorWeight?: number;
  minVectorScore?: number;
}

export interface SearchResult<T extends RankableDocument = RankableDocument> extends RankedHit {
  document: T;
}

export interface SearchResponse<T extends RankableDocument = RankableDocument> {
  /** 'text' means that vectors were not used; the caller may want to log it. */
  mode: 'hybrid' | 'text';
  /** Share of the documents that has a vector, 0..1. */
  coverage: number;
  results: SearchResult<T>[];
}
