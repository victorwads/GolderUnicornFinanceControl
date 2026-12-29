import { cosineSimilarity } from '../models/cosineSimilarity';
import { relevanceOf } from '../models/embeddingModel';
import type {
  Embedder,
  EmbeddingRole,
  ModelStatus,
  RankableDocument,
  SemanticSearchState,
  StoredVector,
  SyncProgress,
  SyncReport,
  VectorStore,
} from '../models/types';
import { whenIdle } from './idle';
import { deleteAllSemanticSearchData, IndexedDbVectorStore, MemoryVectorStore } from './vectorStore';

/** Small, so that pausing is quick and a search never waits long for its turn. */
const BATCH_SIZE = 4;
const QUERY_TIMEOUT_MS = 1500;

export interface SemanticSearchOptions {
  userId: string;
  /**
   * Raw secret of the unlocked session (CryptoPassRepository.getSyncHash(uid)?.buffer).
   * Without it the vectors stay in memory and nothing is written to disk.
   */
  encryptionSecret: ArrayBuffer | null;
  embedder: Embedder;
  store?: VectorStore;
  paused?: boolean;
}

interface EngineContext {
  embedder: Embedder;
  store: VectorStore;
  /** False until the app asks for the model; no download may start before that. */
  isModelRequested(): boolean;
  isPaused(): boolean;
  isClosed(): boolean;
  /** Collections share one model, so their batches take turns, each when the browser is idle. */
  takeTurn<T>(action: () => Promise<T>): Promise<T>;
  notify(): void;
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
  /** False until a whole list was seen: before that, an unknown stored vector is not garbage. */
  private isWhole = false;
  private work: Promise<unknown> = Promise.resolve();

  constructor(private readonly namespace: string, private readonly context: EngineContext) {}

  get size(): number {
    return this.documents.size;
  }

  get missing(): number {
    return this.missingIds().length;
  }

  /** Some documents may be unknown, for example a history that is only partly on this device. */
  get isPartial(): boolean {
    return this.documents.size > 0 && !this.isWhole;
  }

  /**
   * Makes the collection match this complete list: new and changed documents are
   * embedded, missing ones are deleted. For an incomplete list use upsert().
   * The promise resolves when the vectors are done.
   */
  sync(documents: readonly T[], onProgress?: (progress: SyncProgress) => void): Promise<SyncReport> {
    const incoming = new Set(documents.map((document) => document.id));
    const removed = [...this.documents.keys()].filter((id) => !incoming.has(id));
    removed.forEach((id) => this.forget(id));
    documents.forEach((document) => this.put(document));
    this.isWhole = true;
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
    // The new totals are known at once, before any vector
    this.context.notify();
    const run = this.work.then(() => this.updateVectors(removedBefore, onProgress));
    this.work = run;
    return run;
  }

  /** Resolves when the work asked so far is over: stored vectors read and missing ones created. */
  async settled(): Promise<void> {
    await this.work;
  }

  /**
   * Embeds the query and returns how related each document is, from 0 to 1, or undefined
   * for a document without a vector. Null means that the model is not able to answer now.
   */
  async prepareQuery(query: string, timeoutMs = QUERY_TIMEOUT_MS): Promise<((id: string) => number | undefined) | null> {
    const canUseVectors = Boolean(query.trim()) && this.vectors.size > 0
      && this.context.isModelRequested() && !this.context.isClosed()
      && this.context.embedder.status.state === 'ready';
    if (!canUseVectors) return null;
    const embedded = await withTimeout(this.context.embedder.embed([query], 'query'), timeoutMs);
    const queryVector = embedded?.[0];
    if (!queryVector) return null;
    return (id) => {
      const vector = this.currentVector(id);
      return vector && relevanceOf(cosineSimilarity(queryVector, vector));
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
    const isSameText = this.documents.get(document.id)?.text === document.text;
    this.documents.set(document.id, document);
    if (!isSameText) this.hashes.set(document.id, contentHash(document.text));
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
      await this.loadStored();
    } catch (reason) {
      error = toError(reason);
    }
    const reused = [...missingBefore].filter((id) => this.currentVector(id)).length;
    removed += this.dropOrphans();
    try {
      await this.removeStale();
    } catch (reason) {
      error = toError(reason);
    }

    this.context.notify();

    if (this.context.isModelRequested()) {
      const groups = this.groupByText(this.missingIds());
      const total = groups.reduce((sum, ids) => sum + ids.length, 0);
      let done = 0;
      let batch: string[][];
      while ((batch = groups.splice(0, BATCH_SIZE)).length > 0) {
        if (this.context.isClosed() || this.context.isPaused()) break;
        let created: StoredVector[];
        try {
          created = await this.context.takeTurn(() => this.embedBatch(batch));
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
        done += batch.reduce((sum, ids) => sum + ids.length, 0);
        onProgress?.({ done, total });
        this.context.notify();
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

  /** The same purchase repeats many times: equal texts are embedded once. */
  private groupByText(ids: string[]): string[][] {
    const groups = new Map<string, string[]>();
    for (const id of ids) {
      const hash = this.hashes.get(id)!;
      const group = groups.get(hash);
      if (group) group.push(id);
      else groups.set(hash, [id]);
    }
    return [...groups.values()];
  }

  private async embedBatch(groups: string[][]): Promise<StoredVector[]> {
    // Documents may have changed or gone since the list was made.
    const items = groups.flatMap((ids) => {
      const id = ids.find((candidate) => this.documents.has(candidate));
      return id ? [{ ids, hash: this.hashes.get(id)!, text: this.documents.get(id)!.text }] : [];
    });
    const missing = items.filter(({ hash }) => !this.vectorOfHash(hash));
    const vectors = missing.length
      ? await this.context.embedder.embed(missing.map((item) => item.text), 'document')
      : [];
    if (vectors.length !== missing.length) throw new Error('Embedder returned an unexpected number of vectors');
    const created = new Map(missing.map(({ hash }, index) => [hash, vectors[index]]));

    return items.flatMap(({ ids, hash }) => {
      const vector = created.get(hash) ?? this.vectorOfHash(hash);
      if (!vector) return [];
      return ids.filter((id) => this.hashes.get(id) === hash).map((id) => {
        this.vectors.set(id, { hash, vector });
        return { namespace: this.namespace, id, hash, vector };
      });
    });
  }

  private vectorOfHash(hash: string): Float32Array | undefined {
    for (const indexed of this.vectors.values()) if (indexed.hash === hash) return indexed.vector;
    return undefined;
  }

  /** Reads the saved vectors once. */
  private async loadStored(): Promise<void> {
    if (this.storedLoaded || this.context.isClosed()) return;
    await this.context.storageReady;
    const stored = await this.context.store.load(this.namespace, this.context.embedder.modelId);
    if (this.context.isClosed()) return;
    this.storedLoaded = true;
    for (const { id, hash, vector } of stored) {
      if (!this.currentVector(id) && !this.staleIds.has(id)) this.vectors.set(id, { hash, vector });
    }
  }

  /** Vectors of documents that no longer exist, which only a whole list can tell. */
  private dropOrphans(): number {
    if (!this.isWhole) return 0;
    const orphans = [...this.vectors.keys()].filter((id) => !this.documents.has(id));
    orphans.forEach((id) => this.forget(id));
    return orphans.length;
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
  private readonly listeners = new Set<() => void>();
  private turn: Promise<unknown> = Promise.resolve();
  private modelRequested = false;
  private paused: boolean;
  private closed = false;
  private snapshot: SemanticSearchState;

  constructor(options: SemanticSearchOptions) {
    if (!options.userId) throw new Error('SemanticSearch requires a user id');
    this.userId = options.userId;
    this.embedder = options.embedder;
    this.store = options.store ?? (options.encryptionSecret && typeof indexedDB !== 'undefined'
      ? new IndexedDbVectorStore(options.userId, options.encryptionSecret)
      : new MemoryVectorStore());
    this.paused = options.paused ?? false;
    this.snapshot = { model: this.embedder.status, paused: this.paused, indexed: 0, total: 0, isPartial: false };
    this.context = {
      embedder: this.embedder,
      store: this.store,
      isModelRequested: () => this.modelRequested,
      isPaused: () => this.paused,
      isClosed: () => this.closed,
      takeTurn: (action) => {
        const run = this.turn.then(() => whenIdle()).then(action);
        this.turn = run.catch(() => undefined);
        return run;
      },
      notify: () => this.notify(),
      storageReady: this.store.pruneOtherModels(this.embedder.modelId).catch(() => undefined),
    };
    activeEngines.add(this);
    this.embedder.subscribe(() => this.notify());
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

  /** The same object until something changes, as useSyncExternalStore requires. */
  get state(): SemanticSearchState {
    return this.snapshot;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Stops creating vectors after the current batch. Search keeps using the ones that exist. */
  pause(): void {
    this.paused = true;
    this.notify();
  }

  resume(): void {
    this.paused = false;
    this.notify();
    this.reindexAll();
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

  private notify(): void {
    if (this.closed) return;
    let total = 0;
    let missing = 0;
    let isPartial = false;
    for (const collection of this.collections.values()) {
      isPartial ||= collection.isPartial;
      total += collection.size;
      missing += collection.missing;
    }
    this.snapshot = { model: this.embedder.status, paused: this.paused, indexed: total - missing, total, isPartial };
    this.listeners.forEach((listener) => listener());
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
