import {
  getFirestore,
  // Types
  Firestore,
  CollectionReference, Query, Timestamp,
  DocumentData, DocumentReference, QuerySnapshot, WriteBatch,
  // Actions
  getDocsFromCache, getDocs, setDoc, writeBatch, getDoc, getDocFromCache,
  collection, deleteField, doc, limit, orderBy, query, serverTimestamp, where,
  onSnapshot,
} from "firebase/firestore";

import { DocumentModel } from "@models";
import { ProjectStorage } from "@utils/ProjectStorage";
import { addResourceUse } from "./ResourcesUseRepositoryShared";
import { notifyWriteRejection } from "./writeRejections";
import { advanceCursor, readCursor, syncStateKey } from "./syncState";

const queryField: keyof DocumentModel = "_updatedAt";

/** Kept below the 500 operations a Firestore batch has historically accepted. */
export const MAX_BATCH_WRITES = 400;
/** A merge may need to rewrite the document first (see DocumentWrite). */
const MAX_MERGE_WRITES = 2;
/** How long a write may wait for the server before it is treated as queued. */
export const WRITE_ACK_TIMEOUT_MS = 5000;

/** `pending`: in the local cache and queued on disk, not yet confirmed by the server. */
export type WriteState = "synced" | "pending";
type WriteRejectedListener = (ids: string[], error: Error) => void;

/**
 * A deleted document that stays when the whole collection is deleted. It is the change that the
 * other devices receive: the deletions themselves leave nothing to be found by date.
 */
const WIPED_ID = "_wiped";
/** Documents decrypted at the same time: much faster than one by one, with bounded memory. */
const DECODE_BATCH = 500;

type SyncResult = { snap: QuerySnapshot<any>; at: number; full: boolean };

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
  private localRef: Promise<void> | null = null;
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

  /**
   * What is on this device, without waiting for the server, which goes on being read: the
   * listeners are called when it ends. The same as waitUntilReady() when there is nothing here.
   */
  public waitUntilLocal(): Promise<void> {
    if (this.waitFinished) return Promise.resolve();
    this.localRef ??= this.loadLocal().catch((error) => {
      this.localRef = null;
      throw error;
    });
    return this.localRef;
  }

  private async loadLocal(): Promise<void> {
    if (!this.hasSyncedOnce) return this.waitUntilReady();
    const at = ++this.clock;
    const { docs } = await this.readLocal();
    // The browser may have erased the documents and kept the record of having read them
    if (docs.length === 0) return this.waitUntilReady();
    for (const model of await this.decode(docs)) this.applyToCache(model, at);
    this.waitUntilReady()
      .then(() => this.callEventListenners())
      .catch((error) => console.warn(`Could not update ${this.collectionName}`, error));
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
    this.localRef = null;
    this.inited = false;
    this.syncInFlight = null;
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
  protected async createUpdatedSinceQuery(since: Timestamp): Promise<Query<any, DocumentData>> {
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
    return this.readCursor() !== null;
  }

  /** Whether the server ever sent the whole collection to this device. Until then, empty does not mean none. */
  public get hasSyncedOnce(): boolean {
    return ProjectStorage.get(syncStateKey(this.collectionName)) !== null;
  }

  /** What is on this device may no longer exist. */
  protected forgetSync(): void {
    ProjectStorage.remove(syncStateKey(this.collectionName));
  }

  /** @returns the new sync that takes the place of the one that found it. */
  protected async syncAfterWipe(): Promise<SyncResult | null> {
    return this.runSync(true);
  }

  /** Whether everything was deleted since the last sync. */
  private async isWiped(docs: QuerySnapshot<any>["docs"]): Promise<boolean> {
    const mark = docs.find(({ id, metadata }) => id === WIPED_ID && !metadata.hasPendingWrites);
    const date = mark && await this.readUpdatedAt(mark.data());
    const cursor = this.readCursor();
    return !!date && !!cursor && date > cursor;
  }

  /** A sync that started before now does not serve who asks from now on. */
  protected leaveSync(): void {
    this.syncInFlight = null;
  }

  /** Up to where the changes of the server are on this device. Null before the first answer. */
  protected readCursor(): Timestamp | null {
    return readCursor(syncStateKey(this.collectionName));
  }

  /** @param docs everything the server had after the cursor, or the whole collection. */
  protected async advanceCursor(docs: QuerySnapshot<any>["docs"]): Promise<void> {
    const ref = this.ref;
    const dates = await Promise.all(docs
      .filter((document) => !document.metadata.hasPendingWrites)
      .map((document) => this.readUpdatedAt(document.data())));
    if (ref !== this.ref || this.isClosed) return;
    advanceCursor(syncStateKey(this.collectionName), dates.filter((date) => date !== null));
  }

  protected async readUpdatedAt(data: DocumentData): Promise<Timestamp | null> {
    return data[queryField] instanceof Timestamp ? data[queryField] : null;
  }

  /** One question for each way the date may be stored. */
  protected async createNewestQueries(limitDate: Timestamp): Promise<Query<any, DocumentData>[]> {
    return [query(this.ref, where(queryField, "<=", limitDate), orderBy(queryField, "desc"), limit(1))];
  }

  /** The server confirmed that the persistent cache has the whole collection. */
  protected onFullSync(): void { }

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
    // Reading everything needs everything on the device. The browser may erase the documents
    // and keep the cursor: seen before the sync, which brings some of them
    const isErased = !this.inited && (await getDocsFromCache(query(this.ref, limit(1)))).docs.length === 0;
    const sync = this.syncWithServer(isErased || !this.hasAllLocally());
    if (this.inited || isOffline()) {
      this.publishInBackground(sync);
    } else {
      await sync;
      this.inited = true;
    }

    const at = ++this.clock;
    const local = await this.readLocal(fieldsFilter);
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
    if (model.id === WIPED_ID) return false;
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

    const related = new Set(await this.getRelatedKeys(id, null, false));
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

  public async set(model: Model|DocumentData, merge: boolean = false): Promise<DocumentReference<Model>> {
    const isNew = !model.id;
    const result: DocumentReference<any> = doc(this.ref, isNew ? this.newId() : model.id);
    const writes = await this.prepareWrites(result.id, model, !isNew && merge);
    const { data } = writes[writes.length - 1];

    const related = new Set(await this.getRelatedKeys(result.id, model, !isNew && merge));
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
   */
  protected async getRelatedKeys(
    _id: string, _next: Model | DocumentData | null, _merge: boolean
  ): Promise<string[]> {
    return [];
  }

  protected addRelatedWrites(_batch: WriteBatch, _keys: Set<string>): void { }

  /**
   * Called before the write and again when getCache() reflects its result, confirmed or not:
   * what was computed in between may have only part of the change.
   */
  protected onRelatedChange(_keys: Set<string>): void { }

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
    if (related.size > 0) this.addRelatedWrites(batch, related);
    await batch.commit();
    if (related.size > 0) addResourceUse({ db: { remote: { writes: countDocuments(related) } } });
  }

  /** Models that must be written atomically, in the same batch, return the same key. */
  protected getAtomicKey(_model: Model): string | undefined {
    return undefined;
  }

  /** Groups changes in batches within the limit, counting the related documents. */
  private async splitInBatches<T extends Change<Model>>(changes: T[], merge = false, writesEach = 1): Promise<ChangeBatch<T>[]> {
    const groups = new Map<unknown, { items: T[]; related: Set<string> }>();
    for (const change of changes) {
      const key = (change.next && this.getAtomicKey(change.next)) ?? change;
      let group = groups.get(key);
      if (!group) groups.set(key, group = { items: [], related: new Set() });
      group.items.push(change);
      for (const related of await this.getRelatedKeys(change.id, change.next, merge)) group.related.add(related);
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
      // Until the server gives the time of a write made here
      data?.[queryField] === null && { [queryField]: new Date() },
    );
  }

  protected async toFirestore(model: Model|DocumentData): Promise<DocumentData> {
    const data = {
      ...model,
      _updatedAt: serverTimestamp(),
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

  /** Brings server changes into the persistent cache. */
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
    const at = ++this.clock;
    const cursor = this.readCursor();
    const full = forceFull || !cursor;

    const source = full ? ref : await this.createUpdatedSinceQuery(cursor!);
    const snap = await getDocs(source).catch(this.getErrorHanlder("listing"));
    addResourceUse({
      db: { remote: { queryReads: 1, docReads: snap.metadata.fromCache ? 0 : snap.docs.length } }
    });

    // Offline, Firestore answers from its cache: that proves nothing about the server
    if (!snap.metadata.fromCache && ref === this.ref && !this.isClosed) {
      if (!full && await this.isWiped(snap.docs)) {
        this.forgetSync();
        const again = await this.syncAfterWipe();
        if (again) return again;
      }
      await this.advanceCursor(snap.docs);
      if (full) this.onFullSync();
    }
    return { snap, at, full };
  }

  protected publishInBackground(sync: Promise<SyncResult>): void {
    sync
      .then(async ({ snap, at }) => {
        let changed = false;
        for (const model of await this.decode(snap.docs)) {
          const cached = this.cache[model.id];
          const isSame = cached
            && Number(cached._updatedAt) === Number(model._updatedAt)
            && Boolean(cached._deletedAt) === Boolean(model._deletedAt);
          if (isSame) continue;
          if (!cached && !this.shouldKeep(model)) changed = true;
          else if (this.applyToCache(model, at)) changed = true;
        }
        if (changed) this.callEventListenners();
      })
      .catch((error) => console.warn(`Background sync failed for ${this.collectionName}`, error));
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
          if (this.getStored(id) || this.shouldKeep(model)) this.applyToCache(model, at);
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
      if (!snapshot.metadata.fromCache) {
        if (await this.isWiped(snapshot.docs)) this.forgetSync();
        if (this.readCursor()) await this.advanceCursor(snapshot.docs);
      }
      if (isFirst || changes.length > 0) this.callEventListenners();
    }, (error) => {
      this.listenerState = { confirmed: false, pending: false };
      console.error(`Listener of ${this.collectionName} stopped: `, error);
    });
  }

  public async deleteAll(): Promise<void> {
    await this.waitUntilReady();
    const wiped = await this.toFirestore({ _deletedAt: new Date() });
    try {
      for (const { items, related } of await this.splitInBatches([...this.storedIds].filter((id) => id !== WIPED_ID).map((id) => ({ id, next: null })))) {
        // Always waits for the server: callers wipe the local write queue right after
        await this.track(related, async () => {
          await this.commit(related, (batch) => {
            items.forEach(({ id }) => batch.delete(doc(this.ref, id)));
            // In every batch: one may fail, or another device read what is still there
            batch.set(doc(this.ref, WIPED_ID), wiped);
          });
          items.forEach(({ id }) => this.removeFromCache(id));
        });
        addResourceUse({ db: { remote: { writes: items.length }, local: { writes: items.length } } });
      }
    } finally {
      this.callEventListenners();
    }
  }
}
