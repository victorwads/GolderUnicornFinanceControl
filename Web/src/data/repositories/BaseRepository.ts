import {
  getFirestore,
  // Types
  Firestore,
  CollectionReference, Query, Timestamp,
  DocumentData, DocumentReference, QuerySnapshot, WriteBatch,
  // Actions
  getDocsFromCache, getDocs, setDoc, writeBatch, getDoc, getDocFromCache,
  getCountFromServer,
  collection, deleteField, doc, query, where,
  onSnapshot,
} from "firebase/firestore";

import { DocumentModel } from "@models";
import { ProjectStorage } from "@utils/ProjectStorage";
import { addResourceUse } from "./ResourcesUseRepositoryShared";
import { notifyWriteRejection } from "./writeRejections";
import { getRecentSince, readSyncState, SHORT_OVERLAP_MS, SyncState, syncStateKey } from "./syncState";

const queryField: keyof DocumentModel = "_updatedAt";

/** Kept below the 500 operations a Firestore batch has historically accepted. */
export const MAX_BATCH_WRITES = 400;
/** A merge may need to rewrite the document first (see DocumentWrite). */
const MAX_MERGE_WRITES = 2;
/** Previous versions read from the server, one by one, in a single call. */
const MAX_LOOKUPS = 20;
/** How long a write may wait for the server before it is treated as queued. */
export const WRITE_ACK_TIMEOUT_MS = 5000;

/** `pending`: in the local cache and queued on disk, not yet confirmed by the server. */
export type WriteState = "synced" | "pending";
type WriteRejectedListener = (ids: string[], error: Error) => void;

/** Below this, reading costs about the same as asking how many there are. */
const MIN_DOCS_TO_COUNT = 20;
/** Documents decrypted at the same time: much faster than one by one, with bounded memory. */
const DECODE_BATCH = 500;

type SyncResult = { snap: QuerySnapshot<any>; at: number; full: boolean; pruned: boolean };

/** One step of the write of a document. The steps are applied in order, in the same batch. */
export type DocumentWrite = { data: DocumentData; merge: boolean };
type Change<Model> = { id: string; next: Model | null };
type ChangeBatch<T> = { items: T[]; related: Set<string> };
const countDocuments = (keys: Set<string>) => new Set([...keys].map((key) => key.split("/")[0])).size;

const isOffline = () => typeof navigator !== "undefined" && navigator.onLine === false;

export default abstract class BaseRepository<Model extends DocumentModel> {
  protected db: Firestore;
  protected ref: CollectionReference<any>;
  protected collectionName: string;
  protected userId?: string;
  private waitRef: Promise<any> | null = null;
  private inited: boolean = false;
  protected isClosed = false;
  private listenners: ((repository: BaseRepository<Model>) => void)[] = [];
  protected waitFinished: boolean = false;
  private unsubscribeSnapshot?: () => void;
  /** State of the last snapshot of the listener, and the decryption of what it brought. */
  private listenerState = { confirmed: false, pending: false };
  private decoding: Promise<unknown> = Promise.resolve();
  private writeRejectedListeners: Set<WriteRejectedListener> = new Set();
  /** Ids in the memory cache that came from (or were written to) Firestore. */
  protected storedIds: Set<string> = new Set();
  /** Ids made here: their documents cannot exist before they are written. */
  protected createdIds: Set<string> = new Set();
  /** Logical clock: stops slow decryption of an old snapshot from replacing newer data. */
  protected clock = 0;
  private touchedAt: Map<string, number> = new Map();
  private syncInFlight: { full: boolean; promise: Promise<SyncResult> } | null = null;
  /** Same lower bound for the whole session, so Firestore can resume the query. */
  private recentSince: Promise<{ since: Date; isWide: boolean }> | null = null;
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
      this.listenerState = { confirmed: false, pending: false };
    }
  }

  /** Reports writes that resolved as `pending` and were later refused by the server. */
  public addWriteRejectedListener(listener: WriteRejectedListener): () => void {
    this.writeRejectedListeners.add(listener);
    return () => { this.writeRejectedListeners.delete(listener); };
  }

  /**
   * True when the listener is connected, everything the server sent is already in
   * getCache() and no local change is waiting to be sent.
   */
  public async isLive(): Promise<boolean> {
    await this.decoding;
    return !!this.unsubscribeSnapshot && this.listenerState.confirmed && !this.listenerState.pending;
  }

  /** Whether the listener is connected, even with local changes waiting to be sent. */
  protected isConfirmed(): boolean {
    // The listener takes a while to notice that the connection was lost
    return !isOffline() && !!this.unsubscribeSnapshot && this.listenerState.confirmed;
  }

  /** Reads a document of the persistent cache, which may not be in memory. */
  protected async readStored(id: string): Promise<{ model: Model; isPending: boolean } | undefined> {
    const snap = await getDocFromCache(doc(this.ref, id)).catch(() => null);
    if (!snap?.exists()) return undefined;
    return { model: await this.fromFirestore(snap.id, snap.data()), isPending: snap.metadata.hasPendingWrites };
  }

  /** Undefined when it does not exist, null when the server did not answer. */
  protected async readFromServer(id: string): Promise<Model | undefined | null> {
    const snap = await getDoc(doc(this.ref, id)).catch(() => null);
    if (!snap || snap.metadata.fromCache) return null;
    addResourceUse({ db: { remote: { docReads: 1 } } });
    return snap.exists() ? this.fromFirestore(snap.id, snap.data()) : undefined;
  }

  /** Id for a document that has not been written yet. */
  public newId(): string {
    const { id } = doc(this.ref);
    this.createdIds.add(id);
    return id;
  }

  protected callEventListenners() {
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

  /** Documents of this collection with changes the server has not confirmed yet, from any tab. */
  public async countPendingWrites(): Promise<number> {
    const local = await getDocsFromCache(this.ref);
    return local.docs.filter((document) => document.metadata.hasPendingWrites).length;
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

  /** The account was left: answers still on their way must not record anything on this device. */
  public close(): void {
    this.isClosed = true;
  }

  public async reset(userId?: string) {
    this.isClosed = false;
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

  /** Whether the persistent cache has the whole collection, apart from recent changes. */
  protected hasAllLocally(): boolean {
    return this.readState() !== null;
  }

  /** Whether the server ever sent the whole collection to this device. Until then, empty does not mean none. */
  public get hasSyncedOnce(): boolean {
    return ProjectStorage.get(syncStateKey(this.collectionName)) !== null;
  }

  protected readState(now: number = Date.now()): SyncState | null {
    return readSyncState(syncStateKey(this.collectionName), now);
  }

  /** The same for the whole session. `isWide` when it does the work of the large overlap. */
  protected getRecentSince(): Promise<{ since: Date; isWide: boolean }> {
    this.recentSince ??= this.chooseRecentSince();
    return this.recentSince;
  }

  /**
   * After an import the large overlap has thousands of documents that are already here. For
   * 1 read per 1000 the server tells whether there is any other. This does not see a second
   * change to a document of that time, made by a device that was offline.
   */
  private async chooseRecentSince(): Promise<{ since: Date; isWide: boolean }> {
    const now = Date.now();
    const state = this.readState();
    if (!state) return { since: new Date(now - SHORT_OVERLAP_MS), isWide: false };

    const { short, wide } = getRecentSince(state, now);
    if (!wide) return { since: short, isWide: false };
    const since = new Date(Math.max(wide.getTime(), this.getOldestChange(state)));
    try {
      const source = await this.createUpdatedSinceQuery(since);
      const local = await getDocsFromCache(source);
      if (isOffline() || local.docs.length < MIN_DOCS_TO_COUNT || local.docs.some((item) => item.metadata.hasPendingWrites)) {
        return { since, isWide: true };
      }
      const { count } = (await getCountFromServer(source)).data();
      addResourceUse({ db: { remote: { queryReads: 1, docReads: Math.max(1, Math.ceil(count / 1000)) } } });
      return { since: count === local.docs.length ? short : since, isWide: true };
    } catch {
      return { since, isWide: true };
    }
  }

  /** Changes before this moment were read together with the documents. */
  protected getOldestChange(_state: SyncState): number {
    return 0;
  }

  /** The server confirmed that the persistent cache has the whole collection. */
  protected onFullSync(): void { }

  /** A document changed by another device. `before` only when it was in memory. */
  protected onRemoteChange(_before: Model | undefined, _after: Model): void { }

  /** Whether a document that arrived without being asked for should stay in memory. */
  protected shouldKeep(_model: Model): boolean {
    return true;
  }

  /** Decrypts in batches, keeping the order. */
  protected async decode(docs: { id: string; data(): DocumentData }[]): Promise<Model[]> {
    const models: Model[] = [];
    for (let start = 0; start < docs.length; start += DECODE_BATCH) {
      models.push(...await Promise.all(docs.slice(start, start + DECODE_BATCH)
        .map((snap) => this.fromFirestore(snap.id, snap.data()))));
    }
    return models;
  }

  /**
   * Reads the persistent cache. The first read of a session waits for the server;
   * later ones return at once and publish what the server sends when it arrives.
   */
  private async readSynced(fieldsFilter?: Partial<Model>) {
    let result: SyncResult | undefined;
    // Reading everything needs everything on the device
    const sync = this.syncWithServer(!this.hasAllLocally());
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
    for (const model of await this.decode(local.docs)) {
      const item = this.applyToCache(model, at) ? model : this.getStored(model.id);
      if (item) items.push(item);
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
  protected applyToCache(model: Model, at: number = ++this.clock): boolean {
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

  protected removeFromCache(id: string, at: number = ++this.clock): boolean {
    if ((this.touchedAt.get(id) ?? 0) > at) return false;
    this.touchedAt.set(id, at);
    this.storedIds.delete(id);
    if (!this.cache[id]) return false;
    delete this.cache[id];
    return true;
  }

  /** Frees the memory. The document did not change, so a read already in progress may bring it back. */
  protected evictFromCache(id: string): void {
    this.storedIds.delete(id);
    delete this.cache[id];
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
  private async settleWrite(write: Promise<unknown>, ids: string[], related: Set<string>): Promise<WriteState> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<WriteState>(resolve => {
      timer = setTimeout(() => resolve("pending"), isOffline() ? 0 : WRITE_ACK_TIMEOUT_MS);
    });
    try {
      const state = await Promise.race([write.then((): WriteState => "synced"), timeout]);
      if (state === "pending") {
        this.onPending(ids);
        write.catch(async (error) => {
          console.error(`Queued write rejected in ${this.collectionName}: `, error);
          for (const id of ids) await this.refreshFromLocal(id);
          this.onRelatedChange(related);
          this.callEventListenners();
          this.writeRejectedListeners.forEach((listener) => listener(ids, error));
          notifyWriteRejection({ entityName: this.entityName, ids, error });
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

    const related = new Set(await this.getRelatedKeys(id, null, false, { remaining: 1 }));
    return this.track(related, async () => {
      const state = await this.settleWrite(
        this.commit(related, (batch) => batch.delete(doc(this.ref, id))), [id], related
      );
      this.removeFromCache(id);
      return state;
    }).finally(() => this.callEventListenners());
  }

  /** Soft deletes, atomically up to half of MAX_BATCH_WRITES. */
  public async deleteMany(ids: string[]): Promise<WriteState> {
    return this.mergeMany(ids.map((id) => ({ id, next: null })), () => ({ _deletedAt: new Date() }));
  }

  /** Undoes deleteMany(), atomically up to the same number of ids. */
  public async restore(ids: string[]): Promise<WriteState> {
    const restored = { _deletedAt: deleteField() };
    return this.mergeMany(ids.map((id) => ({ id, next: restored as unknown as Model })), () => restored);
  }

  /** Merges prepared fields into one document. */
  protected async writeMerge(id: string, writes: DocumentWrite[], related: Set<string>): Promise<WriteState> {
    try {
      return await this.track(related, async () => {
        const state = await this.settleWrite(this.commit(related, (batch) => this.addWrites(batch, id, writes)), [id], related);
        await this.refreshFromLocal(id);
        addResourceUse({ db: { remote: { writes: 1 }, local: { writes: 1 } } });
        return state;
      });
    } finally {
      this.callEventListenners();
    }
  }

  private async mergeMany(changes: Change<Model>[], getData: () => DocumentData): Promise<WriteState> {
    let state: WriteState = "synced";
    try {
      for (const { items, related } of await this.splitInBatches(changes, true, MAX_MERGE_WRITES)) {
        const writes = await Promise.all(items.map(({ id }) => this.prepareWrites(id, getData(), true)));
        await this.track(related, async () => {
          const commit = this.commit(related, (batch) =>
            items.forEach(({ id }, index) => this.addWrites(batch, id, writes[index])));
          if (await this.settleWrite(commit, items.map(({ id }) => id), related) === "pending") state = "pending";

          for (const { id } of items) {
            if (this.cache[id]) await this.refreshFromLocal(id);
          }
        });
        addResourceUse({ db: { remote: { writes: items.length }, local: { writes: items.length } } });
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
    const isNew = !model.id;
    const result: DocumentReference<any> = doc(this.ref, isNew ? this.newId() : model.id);
    const writes = await this.prepareWrites(result.id, model, !isNew && merge);
    const { data } = writes[writes.length - 1];
    if (!isNew) data._updatedAt = new Date();

    const related = new Set(await this.getRelatedKeys(result.id, model, !isNew && merge, { remaining: 1 }));
    const acknowledged = await this.track(related, async () => {
      const write = related.size === 0 && writes.length === 1
        ? setDoc(result, data, isNew ? {} : { merge })
        : this.commit(related, (batch) => this.addWrites(batch, result.id, writes));
      const state = await this.settleWrite(write, [result.id], related)
        .catch(this.getErrorHanlder(isNew ? "adding" : "setting", model, data));
      if (isNew) (model as any).id = result.id;

      const cached = this.cache[result.id];
      if (model instanceof this.modelClass) {
        // A merge may carry only some fields: the stored document is the complete one
        if (merge && cached && cached !== model) await this.refreshFromLocal(result.id);
        else this.applyToCache(model);
      } else if (state === "synced") {
        const at = ++this.clock;
        const snap = await getDoc(result);
        if (snap.exists()) this.applyToCache(await this.fromFirestore(snap.id, snap.data()), at);
      } else {
        await this.refreshFromLocal(result.id);
      }
      return state === "synced";
    });

    addResourceUse({
      db: {
        remote: { writes: 1, docReads: model instanceof this.modelClass || !acknowledged ? 0 : 1 },
        local: { writes: 1 },
      }
    });

    this.callEventListenners();
    return result;
  }

  /** What to write to the document. Rejects when it cannot be changed safely. */
  protected async prepareWrites(_id: string, model: Model | DocumentData, merge: boolean): Promise<DocumentWrite[]> {
    return [{ data: await this.toFirestore(model), merge }];
  }

  private addWrites(batch: WriteBatch, id: string, writes: DocumentWrite[]): void {
    writes.forEach(({ data, merge }) => batch.set(doc(this.ref, id), data, { merge }));
  }

  /**
   * Other documents to write together with a change, as "document/detail" keys.
   * Called before the change, while the memory still has the previous version.
   * @param next what will be written; null when the document will be deleted.
   * @param lookups how many documents may still be read from the server in this call.
   */
  protected async getRelatedKeys(
    _id: string, _next: Model | DocumentData | null, _merge: boolean, _lookups: { remaining: number }
  ): Promise<string[]> {
    return [];
  }

  protected addRelatedWrites(_batch: WriteBatch, _keys: Set<string>): void { }

  /** Whether the server is known to accept the related documents. Without them the change is written alone. */
  protected canWriteRelated(): boolean {
    return false;
  }

  /**
   * Called before the write and again when getCache() reflects its result, confirmed or not:
   * what was computed in between may have only part of the change.
   */
  protected onRelatedChange(_keys: Set<string>): void { }

  /** The server did not confirm these documents: the change may only get there much later. */
  protected onPending(_ids: string[]): void { }

  /** The batch with these related documents was not accepted. */
  protected onRelatedFailed(_keys: Set<string>): void { }

  /** The server took the change but refused the related documents. */
  protected onRelatedRefused(): void { }

  protected async track<T>(related: Set<string>, write: () => Promise<T>): Promise<T> {
    this.onRelatedChange(related);
    try {
      return await write();
    } finally {
      this.onRelatedChange(related);
    }
  }

  /** Commits a batch together with its related documents. */
  protected async commit(related: Set<string>, fill: (batch: WriteBatch) => void): Promise<void> {
    const batch = writeBatch(this.db);
    fill(batch);
    if (related.size === 0 || !this.canWriteRelated()) return batch.commit();

    this.addRelatedWrites(batch, related);
    try {
      await batch.commit();
      addResourceUse({ db: { remote: { writes: countDocuments(related) } } });
    } catch (error) {
      this.onRelatedFailed(related);
      if ((error as { code?: string })?.code !== "permission-denied") throw error;
      // The related collection may have left the published rules: the data of the person
      // comes first. If the denial is about the data, this one fails as well.
      const plain = writeBatch(this.db);
      fill(plain);
      await plain.commit();
      this.onRelatedRefused();
      console.error(`Related documents of ${this.collectionName} were refused by the server`, error);
    }
  }

  /** Models that must be written atomically, in the same batch, return the same key. */
  protected getAtomicKey(_model: Model): string | undefined {
    return undefined;
  }

  /** Groups changes in batches within the limit, counting the related documents. */
  private async splitInBatches<T extends Change<Model>>(changes: T[], merge = false, writesEach = 1): Promise<ChangeBatch<T>[]> {
    const lookups = { remaining: MAX_LOOKUPS };
    const groups = new Map<unknown, { items: T[]; related: Set<string> }>();
    for (const change of changes) {
      const key = (change.next && this.getAtomicKey(change.next)) ?? change;
      let group = groups.get(key);
      if (!group) groups.set(key, group = { items: [], related: new Set() });
      group.items.push(change);
      for (const related of await this.getRelatedKeys(change.id, change.next, merge, lookups)) group.related.add(related);
    }

    const batches: ChangeBatch<T>[] = [];
    for (const group of groups.values()) {
      const last = batches[batches.length - 1];
      const joined = last && new Set([...last.related, ...group.related]);
      if (last && (last.items.length + group.items.length) * writesEach + countDocuments(joined!) <= MAX_BATCH_WRITES) {
        last.items.push(...group.items);
        last.related = joined!;
      } else {
        batches.push(group);
      }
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
      const changes = models.map((model) => ({ id: model.id || this.newId(), next: model }));
      for (const { items, related } of await this.splitInBatches(changes, merge, merge ? MAX_MERGE_WRITES : 1)) {
        const writes = await Promise.all(items.map(({ id, next }) => this.prepareWrites(id, next, merge)));
        await this.track(related, async () => {
          const commit = this.commit(related, (batch) =>
            items.forEach(({ id }, index) => this.addWrites(batch, id, writes[index])));
          if (await this.settleWrite(commit, items.map(({ id }) => id), related) === "pending") state = "pending";

          for (const { id, next: model } of items) {
            model.id = id;
            if (merge && this.cache[id] !== model) await this.refreshFromLocal(id);
            else this.applyToCache(model);
          }
        });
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
  protected syncWithServer(full: boolean = false): Promise<SyncResult> {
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
    const state = this.readState(startedAt);
    const full = forceFull || !state;

    let source: Query<any, DocumentData> = ref;
    let isWide = false;
    if (!full) {
      const recent = await this.getRecentSince();
      isWide = recent.isWide;
      source = await this.createUpdatedSinceQuery(recent.since);
    }

    const snap = await getDocs(source).catch(this.getErrorHanlder("listing"));
    addResourceUse({
      db: { remote: { queryReads: 1, docReads: snap.metadata.fromCache ? 0 : snap.docs.length } }
    });

    let pruned = false;
    // Offline, Firestore answers from its cache: that proves nothing about the server
    if (!snap.metadata.fromCache && ref === this.ref && !this.isClosed) {
      const next: SyncState = {
        ...state,
        syncedAt: startedAt,
        fullSyncAt: full ? startedAt : state!.fullSyncAt,
        wideSyncAt: full || isWide ? startedAt : state!.wideSyncAt,
      };
      ProjectStorage.set(stateKey, JSON.stringify(next));
      if (full) this.onFullSync();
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

  protected publishInBackground(sync: Promise<SyncResult>): void {
    sync
      .then(async ({ snap, at, pruned }) => {
        let changed = pruned;
        for (const model of await this.decode(snap.docs)) {
          const cached = this.cache[model.id];
          const isSame = cached
            && Number(cached._updatedAt) === Number(model._updatedAt)
            && Boolean(cached._deletedAt) === Boolean(model._deletedAt);
          if (isSame) continue;
          if (!cached && !this.shouldKeep(model)) changed = true;
          else if (this.applyToCache(model, at)) changed = true;
          if (cached) this.onRemoteChange(cached as Model, model);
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

  /** What the listener follows. */
  protected async createListenerQuery(): Promise<Query<any, DocumentData>> {
    return this.ref;
  }

  private registerCollectionSnapshotListener(): () => void {
    let unsubscribe: (() => void) | undefined;
    let closed = false;
    this.createListenerQuery()
      .then((source) => { if (!closed) unsubscribe = this.listenTo(source); })
      .catch((error) => console.error(`Could not listen to ${this.collectionName}: `, error));
    return () => {
      closed = true;
      unsubscribe?.();
    };
  }

  private listenTo(source: Query<any, DocumentData>): () => void {
    let first = true;
    // Metadata tells when the server confirmed what came from the local cache
    return onSnapshot(source, { includeMetadataChanges: true }, async (snapshot) => {
      const at = ++this.clock;
      const changes = snapshot.docChanges();
      const isFirst = first;
      first = false;
      const decoding = Promise.all(changes.map(async (change) => {
        const { id } = change.doc;
        try {
          // It may only have left what the listener follows
          if (change.type === "removed") return await this.refreshFromLocal(id);
          const model = await this.fromFirestore(id, change.doc.data());
          const before = this.getStored(id);
          if (before || this.shouldKeep(model)) this.applyToCache(model, at);
          // The first snapshot repeats what was already here, and pending changes are our own
          if (!isFirst && !change.doc.metadata.hasPendingWrites) this.onRemoteChange(before, model);
        } catch (error) {
          console.error(`Error reading change of ${this.collectionName}/${id}: `, error);
        }
      }));
      this.decoding = Promise.all([this.decoding, decoding]);
      this.listenerState = {
        confirmed: !snapshot.metadata.fromCache,
        pending: snapshot.metadata.hasPendingWrites,
      };
      await decoding;
      if (isFirst || changes.length > 0) this.callEventListenners();
    }, (error) => {
      this.listenerState = { confirmed: false, pending: false };
      console.error(`Listener of ${this.collectionName} stopped: `, error);
    });
  }

  public async deleteAll(): Promise<void> {
    await this.waitUntilReady();
    try {
      for (const { items, related } of await this.splitInBatches([...this.storedIds].map((id) => ({ id, next: null })))) {
        // Always waits for the server: callers wipe the local write queue right after
        await this.track(related, async () => {
          await this.commit(related, (batch) => items.forEach(({ id }) => batch.delete(doc(this.ref, id))));
          items.forEach(({ id }) => this.removeFromCache(id));
        });
        addResourceUse({ db: { remote: { writes: items.length }, local: { writes: items.length } } });
      }
    } finally {
      this.callEventListenners();
    }
  }
}
