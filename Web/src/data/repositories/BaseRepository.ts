import {
  getFirestore,
  // Types
  Firestore,
  CollectionReference, Query, Timestamp,
  DocumentData, DocumentReference, QuerySnapshot, WriteBatch,
  // Actions
  getDocsFromCache, getDocs, setDoc, writeBatch, getDoc, getDocFromCache,
  getCountFromServer,
  collection, doc, query, where,
  onSnapshot,
  deleteDoc,
} from "firebase/firestore";

import { DocumentModel } from "@models";
import { ProjectStorage } from "@utils/ProjectStorage";
import { addResourceUse } from "./ResourcesUseRepositoryShared";
import { readSyncState, SYNC_OVERLAP_MS, SyncState, syncStateKey } from "./syncState";

const queryField: keyof DocumentModel = "_updatedAt";

/** Kept below the 500 operations a Firestore batch has historically accepted. */
export const MAX_BATCH_WRITES = 400;
/** How long a write may wait for the server before it is treated as queued. */
export const WRITE_ACK_TIMEOUT_MS = 5000;

/** `pending`: in the local cache and queued on disk, not yet confirmed by the server. */
export type WriteState = "synced" | "pending";
type WriteRejectedListener = (ids: string[], error: Error) => void;

/** Documents decrypted at the same time: much faster than one by one, with bounded memory. */
const DECODE_BATCH = 500;

type SyncResult = { snap: QuerySnapshot<any>; at: number; full: boolean; pruned: boolean };

const isOffline = () => typeof navigator !== "undefined" && navigator.onLine === false;

export default abstract class BaseRepository<Model extends DocumentModel> {
  protected db: Firestore;
  protected ref: CollectionReference<any>;
  protected collectionName: string;
  protected userId?: string;
  private waitRef: Promise<any> | null = null;
  private inited: boolean = false;
  private listenners: ((repository: BaseRepository<Model>) => void)[] = [];
  protected waitFinished: boolean = false;
  private unsubscribeSnapshot?: () => void;
  private writeRejectedListeners: Set<WriteRejectedListener> = new Set();
  /** Ids in the memory cache that came from (or were written to) Firestore. */
  private storedIds: Set<string> = new Set();
  /** Logical clock: stops slow decryption of an old snapshot from replacing newer data. */
  private clock = 0;
  private touchedAt: Map<string, number> = new Map();
  private syncInFlight: { full: boolean; promise: Promise<SyncResult> } | null = null;
  /** Same lower bound for the whole session, so Firestore can resume the query. */
  private recentSince: Date | null = null;
  private countVerified: boolean = false;

  constructor(
    public readonly entityName: string,
    private collectionNamePattern: string,
    public readonly modelClass: new (...args: any) => Model
  ) {
    this.collectionName = this.parseCollectionName();
    this.db = getFirestore();
    this.ref = collection(this.db, this.collectionName);
  }

  public addUpdatedEventListenner(listenner: (repository: this) => void) {
    this.listenners.push(listenner as (repository: BaseRepository<Model>) => void);
    if (this.listenners.length === 1) {
      this.unsubscribeSnapshot = this.registerCollectionSnapshotListener();
    }
    return () => this.removeUpdatedEventListenner(listenner);
  }

  public removeUpdatedEventListenner(listenner: (repository: this) => void) {
    this.listenners = this.listenners.filter(l => l !== listenner);
    if (this.listenners.length === 0 && this.unsubscribeSnapshot) {
      this.unsubscribeSnapshot();
      this.unsubscribeSnapshot = undefined;
    }
  }

  /** Reports writes that resolved as `pending` and were later refused by the server. */
  public addWriteRejectedListener(listener: WriteRejectedListener): () => void {
    this.writeRejectedListeners.add(listener);
    return () => { this.writeRejectedListeners.delete(listener); };
  }

  /** Id for a document that has not been written yet. */
  public newId(): string {
    return doc(this.ref).id;
  }

  private callEventListenners() {
    this.listenners.forEach(l => {
      try {
        l(this);
      } catch {}
    });
  }

  protected get safeUserId(): string {
    const userId = this.userId;
    if (!userId) throw new Error('User not authenticated');
    return userId;
  }

  public get isReady(): boolean {
    return this.waitFinished;
  }

  public async waitUntilReady(): Promise<void> {
    if (!this.waitRef) await this.waitInit();
    else await this.waitRef;
  }

  private async handleWait<T>(promisse: Promise<T>): Promise<T> {
    this.waitRef = promisse;
    this.waitFinished = false;
    try {
      const result = await promisse;
      if (this.waitRef === promisse) this.waitFinished = true;
      return result;
    } catch (error) {
      // Allows the next waitUntilReady() to try again
      if (this.waitRef === promisse) this.waitRef = null;
      throw error;
    }
  }

  protected async waitInit(): Promise<void> {
    await this.handleWait(this.getAll());
    console.warn(`Repository ${this.collectionName} initialized with ${Object.keys(this.cache).length} items`);
  }

  public async reset(userId?: string) {
    const userChanged = this.userId !== undefined && this.userId !== userId;
    this.userId = userId;
    this.waitFinished = false;
    this.waitRef = null;
    this.inited = false;
    this.syncInFlight = null;
    this.recentSince = null;
    this.countVerified = false;
    this.collectionName = this.parseCollectionName();
    this.ref = collection(this.db, this.collectionName);
    if (!this.cache || userChanged) {
      this.cache = {};
      this.storedIds.clear();
      this.touchedAt.clear();
    }
  }

  protected async createQuery(field: Partial<Model>): Promise<Query<Model, DocumentData>> {
    const queries = Object.entries(field).map(([key, value]) =>
      Array.isArray(value) ? where(key, "in", value) : where(key, "==", value)
    );
    if (queries.length === 0) {
      return this.ref;
    }

    return query(this.ref, ...queries);
  }

  /** Constraint matching every document whose `_updatedAt` is later than `since`. */
  protected async createUpdatedSinceQuery(since: Date): Promise<Query<any, DocumentData>> {
    return query(this.ref, where(queryField, ">", since));
  }

  /** For stores that cannot express the filter in Firestore (see RepositoryWithCrypt). */
  protected matchesFilter(_item: Model, _filter: Partial<Model>): boolean {
    return true;
  }

  private async readLocal(fieldsFilter?: Partial<Model>): Promise<QuerySnapshot<any>> {
    const result = await getDocsFromCache(
      fieldsFilter ? await this.createQuery(fieldsFilter) : this.ref
    );
    addResourceUse({
      db: {
        local: { queryReads: 1, docReads: result.docs.length },
      }
    });
    return result;
  }

  /**
   * Reads the persistent cache. The first read of a session waits for the server;
   * later ones return at once and publish what the server sends when it arrives.
   */
  private async readSynced(fieldsFilter?: Partial<Model>) {
    let result: SyncResult | undefined;
    const sync = this.syncWithServer();
    if (this.inited || isOffline()) {
      this.publishInBackground(sync);
    } else {
      result = await sync;
      this.inited = true;
    }

    let at = ++this.clock;
    let local = await this.readLocal(fieldsFilter);
    if (result && !result.full && !fieldsFilter && local.docs.length === 0) {
      // The browser may have dropped the persistent cache while keeping the cursor
      result = await this.syncWithServer(true);
      at = ++this.clock;
      local = await this.readLocal();
    }
    if (result?.full) this.countVerified = true;
    return { local, at };
  }

  public async getAll(fieldsFilter?: Partial<Model>): Promise<Model[]> {
    const { local, at } = await this.readSynced(fieldsFilter);

    const items: Model[] = [];
    for (let start = 0; start < local.docs.length; start += DECODE_BATCH) {
      const models = await Promise.all(local.docs.slice(start, start + DECODE_BATCH)
        .map((snap) => this.fromFirestore(snap.id, snap.data())));
      for (const model of models) {
        const item = this.applyToCache(model, at) ? model : this.getStored(model.id);
        if (item) items.push(item);
      }
    }
    this.postQueryProcess(items);
    if (!fieldsFilter) this.verifyLocalCount(local);

    return items.filter(item =>
      !item._deletedAt && (!fieldsFilter || this.matchesFilter(item, fieldsFilter))
    );
  }

  public async getAllRaw(fieldsFilter?: Partial<Model>): Promise<DocumentData[]> {
    const { local } = await this.readSynced(fieldsFilter);

    const result: DocumentData[] = [];
    for (const snap of local.docs) {
      if (fieldsFilter && !this.matchesFilter(await this.fromFirestore(snap.id, snap.data()), fieldsFilter)) continue;
      const item: DocumentData = { id: snap.id, ...this.serializeFirestoreValue(snap.data()) };
      if (!item._deletedAt) result.push(item);
    }
    return result;
  }

  protected addToCache(model: Model): void {
    this.cache[model.id] = model;
  }

  /** Stores data read or written at logical time `at`, unless something newer is already there. */
  private applyToCache(model: Model, at: number = ++this.clock): boolean {
    if ((this.touchedAt.get(model.id) ?? 0) > at) return false;
    this.touchedAt.set(model.id, at);
    this.storedIds.add(model.id);
    this.addToCache(model);
    return true;
  }

  /** What is in memory for a stored document, without the adjustments of getLocalById(). */
  protected getStored(id: string): Model | undefined {
    return this.cache[id] as Model | undefined;
  }

  private removeFromCache(id: string, at: number = ++this.clock): boolean {
    if ((this.touchedAt.get(id) ?? 0) > at) return false;
    this.touchedAt.set(id, at);
    this.storedIds.delete(id);
    if (!this.cache[id]) return false;
    delete this.cache[id];
    return true;
  }

  /** Makes the memory cache match the persistent one, pending writes included. */
  private async refreshFromLocal(id: string): Promise<void> {
    const at = ++this.clock;
    const snap = await getDocFromCache(doc(this.ref, id)).catch(() => null);
    if (snap?.exists()) this.applyToCache(await this.fromFirestore(snap.id, snap.data()), at);
    else this.removeFromCache(id, at);
  }

  /**
   * Firestore only settles a write after the server acknowledges it, which never
   * happens offline. The write is already queued on disk, so stop waiting after a
   * while; if the server rejects it later, the local state is restored.
   */
  private async settleWrite(write: Promise<unknown>, ids: string[]): Promise<WriteState> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<WriteState>(resolve => {
      timer = setTimeout(() => resolve("pending"), isOffline() ? 0 : WRITE_ACK_TIMEOUT_MS);
    });
    try {
      const state = await Promise.race([write.then((): WriteState => "synced"), timeout]);
      if (state === "pending") {
        write.catch(async (error) => {
          console.error(`Queued write rejected in ${this.collectionName}: `, error);
          for (const id of ids) await this.refreshFromLocal(id);
          this.callEventListenners();
          this.writeRejectedListeners.forEach((listener) => listener(ids, error));
        });
      }
      return state;
    } finally {
      clearTimeout(timer);
    }
  }

  public getLocalById(id?: string): Model | undefined {
    return this.cache[id ?? ""] as Model;
  }

  public async delete(id: string, soft: boolean = true): Promise<WriteState> {
    if (soft) return this.deleteMany([id]);

    const state = await this.settleWrite(deleteDoc(doc(this.ref, id)), [id]);
    this.removeFromCache(id);
    this.callEventListenners();
    return state;
  }

  /** Soft deletes, atomically up to MAX_BATCH_WRITES ids. */
  public async deleteMany(ids: string[]): Promise<WriteState> {
    let state: WriteState = "synced";
    try {
      for (let start = 0; start < ids.length; start += MAX_BATCH_WRITES) {
        const chunk = ids.slice(start, start + MAX_BATCH_WRITES);
        const now = new Date();
        const batch = writeBatch(this.db);
        for (const id of chunk) {
          const data = await this.toFirestore({ _deletedAt: now });
          batch.set(doc(this.ref, id), data, { merge: true });
        }
        if (await this.settleWrite(batch.commit(), chunk) === "pending") state = "pending";

        for (const id of chunk) {
          const current = this.cache[id];
          if (!current) continue;
          this.applyToCache(Object.assign(
            Object.create(Object.getPrototypeOf(current)), current, { _deletedAt: now, _updatedAt: now }
          ));
        }
        addResourceUse({ db: { remote: { writes: chunk.length }, local: { writes: chunk.length } } });
      }
    } finally {
      this.callEventListenners();
    }
    return state;
  }

  /**
   * @param _update kept for compatibility. Writes no longer need to sync first,
   * because the sync cursor does not depend on locally written documents.
   */
  public async set(model: Model|DocumentData, merge: boolean = false, _update: boolean = true): Promise<DocumentReference<Model>> {
    const data = await this.toFirestore(model) as Model;
    const isNew = !model.id;
    const result: DocumentReference<any> = isNew ? doc(this.ref) : doc(this.ref, model.id);
    if (!isNew) data._updatedAt = new Date();

    const state = await this.settleWrite(setDoc(result, data, isNew ? {} : { merge }), [result.id])
      .catch(this.getErrorHanlder(isNew ? "adding" : "setting", model, data));
    const acknowledged = state === "synced";
    if (isNew) (model as any).id = result.id;

    const cached = this.cache[result.id];
    if (model instanceof this.modelClass) {
      // A merge may carry only some fields: the stored document is the complete one
      if (merge && cached && cached !== model) await this.refreshFromLocal(result.id);
      else this.applyToCache(model);
    } else if (acknowledged) {
      const at = ++this.clock;
      const snap = await getDoc(result);
      if (snap.exists()) this.applyToCache(await this.fromFirestore(snap.id, snap.data()), at);
    } else {
      await this.refreshFromLocal(result.id);
    }

    addResourceUse({
      db: {
        remote: { writes: 1, docReads: model instanceof this.modelClass || !acknowledged ? 0 : 1 },
        local: { writes: 1 },
      }
    });

    this.callEventListenners();
    return result;
  }

  /** Models that must be written atomically, in the same batch, return the same key. */
  protected getAtomicKey(_model: Model): string | undefined {
    return undefined;
  }

  private splitInBatches(models: Model[]): Model[][] {
    const groups = new Map<unknown, Model[]>();
    for (const model of models) {
      const key = this.getAtomicKey(model) ?? model;
      const group = groups.get(key);
      if (group) group.push(model);
      else groups.set(key, [model]);
    }

    const batches: Model[][] = [];
    for (const group of groups.values()) {
      const last = batches[batches.length - 1];
      if (last && last.length + group.length <= MAX_BATCH_WRITES) last.push(...group);
      else batches.push([...group]);
    }
    return batches;
  }

  /**
   * Fills the id of models that have none. Each batch is atomic; a set larger than
   * MAX_BATCH_WRITES is written in order and stops at the first batch that fails.
   */
  public async saveAll(models: Model[], { merge = false }: { merge?: boolean } = {}): Promise<WriteState> {
    let state: WriteState = "synced";
    try {
      for (const items of this.splitInBatches(models)) {
        const batch: WriteBatch = writeBatch(this.db);
        const refs: [Model, DocumentReference<any>][] = [];
        for (const model of items) {
          const ref = model.id ? doc(this.ref, model.id) : doc(this.ref);
          batch.set(ref, await this.toFirestore(model), { merge });
          refs.push([model, ref]);
        }

        const ids = refs.map(([, ref]) => ref.id);
        if (await this.settleWrite(batch.commit(), ids) === "pending") state = "pending";
        for (const [model, ref] of refs) {
          model.id = ref.id;
          if (merge && this.cache[ref.id] !== model) await this.refreshFromLocal(ref.id);
          else this.applyToCache(model);
        }
        addResourceUse({
          db: {
            remote: { writes: items.length },
            local: { writes: items.length },
          }
        });
      }
    } finally {
      this.callEventListenners();
    }
    return state;
  }

  public getCache(showDeleted: boolean = false): Model[] {
    const result = Object.values(this.cache || {}) as Model[];
    return result.filter(item => showDeleted || !item._deletedAt);
  }

  protected postQueryProcess(items: Model[]): void { }

  protected async fromFirestore(id: string, data: DocumentData): Promise<Model> {
    function findAndReplaceTimestamps(obj: any): any {
      if (Array.isArray(obj)) return obj.map(findAndReplaceTimestamps);
      if (obj && typeof obj === "object") {
        if (obj instanceof Timestamp) return obj.toDate();
        if (obj.constructor === Object) {
          for (const key in obj) {
            obj[key] = findAndReplaceTimestamps(obj[key]);
          }
        }
      }
      return obj;
    }
    return Object.assign(
      new (this.modelClass)(),
      { id },
      findAndReplaceTimestamps(data),
    );
  }

  protected async toFirestore(model: Model|DocumentData): Promise<DocumentData> {
    const data = {
      ...model,
      _updatedAt: new Date(),
    } as any;
    delete data.id;
    return this.removeUndefined(data);
  }

  protected removeUndefined<T>(obj: T): T {
    if (Array.isArray(obj)) {
      return obj
        .map(item => this.removeUndefined(item))
        .filter(item => item !== undefined) as T;
    }
    if (obj !== null && typeof obj === 'object') {
      if (obj.constructor !== Object) return obj;
      return Object.entries(obj).reduce((acc, [key, value]) => {
        const cleaned = this.removeUndefined(value);
        if (cleaned !== undefined) {
          (acc as any)[key] = cleaned;
        }
        return acc;
      }, {}) as T;
    }
    return obj;
  }

  private serializeFirestoreValue<T>(value: T): T {
    if (Array.isArray(value)) {
      return value.map((item) => this.serializeFirestoreValue(item)) as T;
    }
    if (value instanceof Timestamp) {
      return value.toDate() as T;
    }
    if (value && typeof value === "object" && value.constructor === Object) {
      return Object.entries(value).reduce((acc, [key, item]) => {
        (acc as Record<string, unknown>)[key] = this.serializeFirestoreValue(item);
        return acc;
      }, {} as Record<string, unknown>) as T;
    }
    return value;
  }

  /**
   * Brings server changes into the persistent cache.
   *
   * The cursor is the time of the last sync the server confirmed, not the newest
   * `_updatedAt` in the cache: that one advances with local writes and with clocks
   * ahead of time, hiding older changes made by other devices.
   */
  private syncWithServer(full: boolean = false): Promise<SyncResult> {
    const current = this.syncInFlight;
    if (current && (current.full || !full)) return current.promise;

    const entry = { full, promise: this.runSync(full) };
    this.syncInFlight = entry;
    const done = () => {
      if (this.syncInFlight === entry) this.syncInFlight = null;
    };
    entry.promise.then(done, done);
    return entry.promise;
  }

  private async runSync(forceFull: boolean): Promise<SyncResult> {
    const ref = this.ref;
    const stateKey = syncStateKey(this.collectionName);
    const startedAt = Date.now();
    const at = ++this.clock;
    const known = [...this.storedIds];
    const state = readSyncState(stateKey, startedAt);
    const full = forceFull || !state;

    let source: Query<any, DocumentData> = ref;
    if (!full) {
      this.recentSince ??= new Date(state!.syncedAt - SYNC_OVERLAP_MS);
      source = await this.createUpdatedSinceQuery(this.recentSince);
    }

    const snap = await getDocs(source).catch(this.getErrorHanlder("listing"));
    addResourceUse({
      db: { remote: { queryReads: 1, docReads: snap.metadata.fromCache ? 0 : snap.docs.length } }
    });

    let pruned = false;
    // Offline, Firestore answers from its cache: that proves nothing about the server
    if (!snap.metadata.fromCache && ref === this.ref) {
      const next: SyncState = { syncedAt: startedAt, fullSyncAt: full ? startedAt : state!.fullSyncAt };
      ProjectStorage.set(stateKey, JSON.stringify(next));
      if (full) {
        // TODO: Remove it. everything needs to have soft deletes
        const ids = new Set(snap.docs.map((doc) => doc.id));
        for (const id of known) {
          if (!ids.has(id) && this.removeFromCache(id, at)) pruned = true;
        }
      }
    }
    return { snap, at, full, pruned };
  }

  private publishInBackground(sync: Promise<SyncResult>): void {
    sync
      .then(async ({ snap, at, pruned }) => {
        let changed = pruned;
        for (const document of snap.docs) {
          const model = await this.fromFirestore(document.id, document.data());
          const cached = this.cache[model.id];
          const isSame = cached
            && Number(cached._updatedAt) === Number(model._updatedAt)
            && Boolean(cached._deletedAt) === Boolean(model._deletedAt);
          if (!isSame && this.applyToCache(model, at)) changed = true;
        }
        if (changed) this.callEventListenners();
      })
      .catch((error) => console.warn(`Background sync failed for ${this.collectionName}`, error));
  }

  /**
   * Once per session compares the number of documents with the server (1 read per
   * 1000 documents). Catches what no `_updatedAt` query can: hard deletes, documents
   * without that field and creations older than the overlap window.
   */
  private verifyLocalCount(local: QuerySnapshot<any>): void {
    if (this.countVerified || isOffline()) return;
    if (local.docs.some((document) => document.metadata.hasPendingWrites)) return;
    this.countVerified = true;

    getCountFromServer(this.ref)
      .then((result) => {
        const { count } = result.data();
        addResourceUse({
          db: { remote: { queryReads: 1, docReads: Math.max(1, Math.ceil(count / 1000)) } }
        });
        if (count !== local.docs.length) this.publishInBackground(this.syncWithServer(true));
      })
      .catch((error) => {
        this.countVerified = false;
        console.warn(`Could not verify ${this.collectionName}`, error);
      });
  }

  private parseCollectionName(): string {
    const { collectionNamePattern } = this;
    if (!collectionNamePattern.includes("{userId}")) return collectionNamePattern;

    return collectionNamePattern.replace(/\{userId\}/g, this.userId || "nouser");
  }

  private cache: { [key: string]: DocumentData } = {};

  protected getErrorHanlder(name: 'adding' | 'listing' | 'setting', ...args: any[]) {
    return (e: Error) => {
      console.error(`Error ${name} document: `, e, ...args, this);
      throw e;
    };
  }

  private registerCollectionSnapshotListener(): () => void {
    return onSnapshot(this.ref, async (snapshot) => {
      const at = ++this.clock;
      await Promise.all(snapshot.docChanges().map(async (change) => {
        const { id } = change.doc;
        try {
          if (change.type === "removed") this.removeFromCache(id, at);
          else this.applyToCache(await this.fromFirestore(id, change.doc.data()), at);
        } catch (error) {
          console.error(`Error reading change of ${this.collectionName}/${id}: `, error);
        }
      }));
      this.callEventListenners();
    }, (error) => {
      console.error(`Listener of ${this.collectionName} stopped: `, error);
    });
  }

  public async deleteAll(): Promise<void> {
    await this.waitUntilReady();
    const ids = [...this.storedIds];
    try {
      for (let start = 0; start < ids.length; start += MAX_BATCH_WRITES) {
        const chunk = ids.slice(start, start + MAX_BATCH_WRITES);
        const batch = writeBatch(this.db);
        chunk.forEach((id) => batch.delete(doc(this.ref, id)));
        // Always waits for the server: callers wipe the local write queue right after
        await batch.commit();
        chunk.forEach((id) => this.removeFromCache(id));
        addResourceUse({ db: { remote: { writes: chunk.length }, local: { writes: chunk.length } } });
      }
    } finally {
      this.callEventListenners();
    }
  }
}
