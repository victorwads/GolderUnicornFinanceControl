import { rankHybrid } from './hybridRanking';
import { DEFAULT_EMBEDDING_MODEL } from './models';
import type {
  Embedder,
  EmbeddingModelConfig,
  EmbeddingRole,
  ModelStatus,
  RankableDocument,
  SearchOptions,
  SearchResponse,
  StoredVector,
  SyncProgress,
  SyncReport,
  VectorStore,
} from './types';
import { deleteAllSemanticSearchData, IndexedDbVectorStore, MemoryVectorStore } from './vectorStore';
import { WorkerEmbedder } from './workerEmbedder';

const BATCH_SIZE = 16;
const DEFAULT_QUERY_TIMEOUT_MS = 1500;

export interface SemanticSearchOptions {
  userId: string;
  /**
   * Raw secret of the unlocked session (CryptoPassRepository.getSyncHash(uid)?.buffer).
   * Without it the vectors stay in memory and nothing is written to disk.
   */
  encryptionSecret: ArrayBuffer | null;
  model?: EmbeddingModelConfig;
  /** Replaces the real model; used in tests. */
  embedder?: Embedder;
  store?: VectorStore;
}

interface EngineContext {
  embedder: Embedder;
  store: VectorStore;
  /** False until the app asks for the model; no download may start before that. */
  isModelRequested(): boolean;
  isClosed(): boolean;
  storageReady: Promise<void>;
}

interface IndexedVector {
  hash: string;
  vector: Float32Array;
}

/** cyrb53. Detects changed content; it is not a security boundary. */
export function contentHash(text: string): string {
  let high = 0xdeadbeef;
  let low = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    high = Math.imul(high ^ code, 2654435761);
    low = Math.imul(low ^ code, 1597334677);
  }
  high = Math.imul(high ^ (high >>> 16), 2246822507) ^ Math.imul(low ^ (low >>> 13), 3266489909);
  low = Math.imul(low ^ (low >>> 16), 2246822507) ^ Math.imul(high ^ (high >>> 13), 3266489909);
  return (4294967296 * (2097151 & low) + (high >>> 0)).toString(36);
}

function toError(reason: unknown): Error {
  return reason instanceof Error ? reason : new Error(String(reason));
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    promise.then(resolve, () => resolve(null)).finally(() => clearTimeout(timer));
  });
}

/**
 * One independent set of documents, for example transactions or category profiles.
 * No method rejects because of the model or the storage.
 */
export class SemanticCollection<T extends RankableDocument = RankableDocument> {
  private readonly documents = new Map<string, T>();
  private readonly hashes = new Map<string, string>();
  private readonly vectors = new Map<string, IndexedVector>();
  /** Stored ids that no longer match a document. */
  private readonly staleIds = new Set<string>();
  private storedLoaded = false;
  private work: Promise<unknown> = Promise.resolve();

  constructor(private readonly namespace: string, private readonly context: EngineContext) {}

  get size(): number {
    return this.documents.size;
  }

  /**
   * Makes the collection match this complete list: new and changed documents are
   * embedded, missing ones are deleted. Do not call it with a list still loading.
   * Text search sees the new list at once; the promise resolves when vectors are done.
   */
  sync(documents: readonly T[], onProgress?: (progress: SyncProgress) => void): Promise<SyncReport> {
    const incoming = new Set(documents.map((document) => document.id));
    const removed = [...this.documents.keys()].filter((id) => !incoming.has(id));
    removed.forEach((id) => this.forget(id));
    documents.forEach((document) => this.put(document));
    return this.reindex(removed.length, onProgress);
  }

  /** Adds or replaces some documents and keeps the others. */
  upsert(documents: readonly T[], onProgress?: (progress: SyncProgress) => void): Promise<SyncReport> {
    documents.forEach((document) => this.put(document));
    return this.reindex(0, onProgress);
  }

  remove(ids: readonly string[]): Promise<SyncReport> {
    const known = ids.filter((id) => this.documents.has(id));
    ids.forEach((id) => this.forget(id));
    return this.reindex(known.length);
  }

  /** Embeds whatever still has no vector. The engine calls it when the model becomes ready. */
  reindex(removedBefore = 0, onProgress?: (progress: SyncProgress) => void): Promise<SyncReport> {
    const run = this.work.then(() => this.updateVectors(removedBefore, onProgress));
    this.work = run;
    return run;
  }

  async search(query: string, options: SearchOptions = {}): Promise<SearchResponse<T>> {
    const { embedder } = this.context;
    const canUseVectors = Boolean(query.trim()) && this.vectors.size > 0
      && this.context.isModelRequested() && !this.context.isClosed();
    const embedded = canUseVectors
      ? await withTimeout(embedder.embed([query], 'query'), options.timeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS)
      : null;
    const queryVector = embedded?.[0] ?? null;

    const hits = rankHybrid({
      query,
      documents: this.documents.values(),
      queryVector,
      vectorOf: (id) => this.currentVector(id),
      limit: options.limit,
      vectorWeight: options.vectorWeight,
      minVectorScore: options.minVectorScore ?? embedder.minVectorScore,
    });
    return {
      mode: queryVector ? 'hybrid' : 'text',
      coverage: this.documents.size ? 1 - this.missingIds().length / this.documents.size : 1,
      results: hits.map((hit) => ({ ...hit, document: this.documents.get(hit.id)! })),
    };
  }

  /** Drops the decrypted texts and vectors held in memory. */
  clearMemory(): void {
    this.documents.clear();
    this.hashes.clear();
    this.vectors.clear();
    this.staleIds.clear();
  }

  private put(document: T): void {
    if (this.context.isClosed()) return;
    this.documents.set(document.id, document);
    this.hashes.set(document.id, contentHash(document.text));
    this.staleIds.delete(document.id);
  }

  private forget(id: string): void {
    this.documents.delete(id);
    this.hashes.delete(id);
    this.vectors.delete(id);
    this.staleIds.add(id);
  }

  /** A vector made from an older text of the document must not be used. */
  private currentVector(id: string): Float32Array | undefined {
    const indexed = this.vectors.get(id);
    return indexed && indexed.hash === this.hashes.get(id) ? indexed.vector : undefined;
  }

  private missingIds(): string[] {
    return [...this.documents.keys()].filter((id) => !this.currentVector(id));
  }

  private async updateVectors(removedBefore: number, onProgress?: (progress: SyncProgress) => void): Promise<SyncReport> {
    let error: Error | undefined;
    let removed = removedBefore;
    let embedded = 0;
    const missingBefore = new Set(this.missingIds());

    try {
      removed += await this.loadStored();
    } catch (reason) {
      error = toError(reason);
    }
    const reused = [...missingBefore].filter((id) => this.currentVector(id)).length;
    try {
      await this.removeStale();
    } catch (reason) {
      error = toError(reason);
    }

    if (this.context.isModelRequested()) {
      const pending = this.missingIds();
      for (let start = 0; start < pending.length && !this.context.isClosed(); start += BATCH_SIZE) {
        let created: StoredVector[];
        try {
          created = await this.embedBatch(pending.slice(start, start + BATCH_SIZE));
        } catch (reason) {
          error = toError(reason);
          break;
        }
        embedded += created.length;
        try {
          await this.context.store.save(this.context.embedder.modelId, created);
        } catch (reason) {
          // The vectors still work in memory; only the next session has to rebuild them.
          error = toError(reason);
        }
        onProgress?.({ done: Math.min(start + BATCH_SIZE, pending.length), total: pending.length });
      }
      // A document may have been deleted while its batch was being saved.
      await this.removeStale().catch((reason) => { error = toError(reason); });
    }

    const missing = this.missingIds().length;
    return {
      status: missing === 0 && !this.context.isClosed() ? 'complete' : 'degraded',
      total: this.documents.size,
      embedded,
      reused,
      removed,
      missing,
      ...(error ? { error } : {}),
    };
  }

  private async embedBatch(ids: string[]): Promise<StoredVector[]> {
    // The document may have changed or gone since the list was made.
    const items = ids.flatMap((id) => {
      const document = this.documents.get(id);
      const hash = this.hashes.get(id);
      return document && hash ? [{ id, hash, text: document.text }] : [];
    });
    const vectors = await this.context.embedder.embed(items.map((item) => item.text), 'document');
    if (vectors.length !== items.length) throw new Error('Embedder returned an unexpected number of vectors');

    const created: StoredVector[] = [];
    items.forEach(({ id, hash }, index) => {
      if (this.hashes.get(id) !== hash) return;
      this.vectors.set(id, { hash, vector: vectors[index] });
      created.push({ namespace: this.namespace, id, hash, vector: vectors[index] });
    });
    return created;
  }

  /** Reads the saved vectors once. Returns how many belong to deleted documents. */
  private async loadStored(): Promise<number> {
    if (this.storedLoaded || this.context.isClosed()) return 0;
    await this.context.storageReady;
    const stored = await this.context.store.load(this.namespace, this.context.embedder.modelId);
    if (this.context.isClosed()) return 0;
    this.storedLoaded = true;
    let orphans = 0;
    for (const { id, hash, vector } of stored) {
      if (this.documents.has(id)) {
        if (!this.currentVector(id)) this.vectors.set(id, { hash, vector });
      } else if (!this.staleIds.has(id)) {
        this.staleIds.add(id);
        orphans += 1;
      }
    }
    return orphans;
  }

  private async removeStale(): Promise<void> {
    if (!this.staleIds.size || this.context.isClosed()) return;
    const ids = [...this.staleIds];
    await this.context.store.remove(this.namespace, ids);
    ids.forEach((id) => { if (!this.documents.has(id)) this.staleIds.delete(id); });
  }
}

const activeEngines = new Set<SemanticSearch>();

/** Local semantic search for one user. Create it after the session is unlocked. */
export class SemanticSearch {
  readonly userId: string;
  private readonly embedder: Embedder;
  private readonly store: VectorStore;
  private readonly context: EngineContext;
  private readonly collections = new Map<string, SemanticCollection<any>>();
  private modelRequested = false;
  private closed = false;

  constructor(options: SemanticSearchOptions) {
    if (!options.userId) throw new Error('SemanticSearch requires a user id');
    this.userId = options.userId;
    this.embedder = options.embedder ?? new WorkerEmbedder({ model: options.model ?? DEFAULT_EMBEDDING_MODEL });
    this.store = options.store ?? (options.encryptionSecret && typeof indexedDB !== 'undefined'
      ? new IndexedDbVectorStore(options.userId, options.encryptionSecret)
      : new MemoryVectorStore());
    this.context = {
      embedder: this.embedder,
      store: this.store,
      isModelRequested: () => this.modelRequested,
      isClosed: () => this.closed,
      storageReady: this.store.pruneOtherModels(this.embedder.modelId).catch(() => undefined),
    };
    activeEngines.add(this);
    // Also covers a model that failed at first and recovered on a later search.
    this.embedder.subscribe((status) => {
      if (status.state === 'ready') this.reindexAll();
    });
  }

  /** Identifies the vector space of embed(). */
  get modelId(): string {
    return this.embedder.modelId;
  }

  /**
   * Raw normalized vectors, for scorers outside of a collection. Rejects until
   * loadModel() is called, so typing in a form can never start the download.
   */
  async embed(texts: string[], role: EmbeddingRole): Promise<Float32Array[]> {
    if (!this.modelRequested || this.closed) throw new Error('Embedding model was not requested');
    return this.embedder.embed(texts, role);
  }

  get modelStatus(): ModelStatus {
    return this.embedder.status;
  }

  onModelStatus(listener: (status: ModelStatus) => void): () => void {
    return this.embedder.subscribe(listener);
  }

  /**
   * The only call that may download the model, so make it from a user action and
   * never from the home screen. Resolves to false on failure; search keeps working
   * with text. Collections already synced are indexed in the background afterwards.
   */
  async loadModel(): Promise<boolean> {
    if (this.closed) return false;
    this.modelRequested = true;
    try {
      await this.embedder.load();
    } catch {
      return false;
    }
    if (this.closed) return false;
    this.reindexAll();
    return true;
  }

  /** Collections do not share documents, so deletion by absence stays inside each one. */
  collection<T extends RankableDocument = RankableDocument>(namespace: string): SemanticCollection<T> {
    let collection = this.collections.get(namespace);
    if (!collection) {
      collection = new SemanticCollection<T>(namespace, this.context);
      this.collections.set(namespace, collection);
    }
    return collection;
  }

  /** Stops the worker and frees memory. The encrypted vectors stay for the next session. */
  close(): void {
    this.release();
    this.store.close();
  }

  /** Same as close(), and deletes the stored vectors of this user. */
  async destroy(): Promise<void> {
    this.release();
    await this.store.destroy();
  }

  private reindexAll(): void {
    this.collections.forEach((collection) => void collection.reindex());
  }

  private release(): void {
    this.closed = true;
    activeEngines.delete(this);
    this.embedder.dispose();
    this.collections.forEach((collection) => collection.clearMemory());
  }
}

/** The engine opened for this user, so that screens share one model and one worker. */
export function getActiveSemanticSearch(userId: string): SemanticSearch | null {
  return [...activeEngines].find((engine) => engine.userId === userId) ?? null;
}

/**
 * Logout cleanup: stops every engine and deletes the vectors of all users of this
 * browser. Never rejects, so it cannot block the logout; false means data may remain.
 */
export async function clearSemanticSearch(): Promise<boolean> {
  const results = await Promise.allSettled([...activeEngines].map((engine) => engine.destroy()));
  try {
    await deleteAllSemanticSearchData();
  } catch {
    return false;
  }
  return results.every((result) => result.status === 'fulfilled');
}
