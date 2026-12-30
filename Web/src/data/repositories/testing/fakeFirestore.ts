import { Timestamp } from "firebase/firestore";

/**
 * Small in-memory Firestore for the repository tests: one server, one local cache and
 * writes that can be held (offline) or refused. Use with vi.mock("firebase/firestore").
 */
export type Data = Record<string, any>;
type Condition = { match: (data: Data) => boolean; order?: string; descending?: boolean; limit?: number; after?: Data };
export type Ref = { kind: "collection" | "query"; path: string; conditions: Condition[] };
export type DocRef = { kind: "doc"; id: string; path: string };

const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/"));
const idOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** Same as Firestore: Dates become Timestamps, undefined is refused. */
export function store(value: any): any {
  if (value === undefined) throw new Error("Unsupported field value: undefined");
  if (value instanceof Date) return Timestamp.fromDate(value);
  if (Array.isArray(value)) return value.map(store);
  if (value && value.constructor === Object)
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, store(v)]));
  return value;
}

/** Firestore ranges and equality only match values of the same type. */
function compare(actual: any, expected: any): number | null {
  const a = actual instanceof Timestamp ? "timestamp" : typeof actual;
  const b = expected instanceof Timestamp ? "timestamp" : typeof expected;
  // Until the server answers, its time is later than any other
  if (sentinelOf(actual) === "serverTimestamp") return b === "timestamp" ? 1 : null;
  if (a !== b) return null;
  if (a === "timestamp") return (actual > expected ? 1 : actual < expected ? -1 : 0);
  return actual < expected ? -1 : actual > expected ? 1 : 0;
}

/** increment() and deleteField(), as the SDK creates them. */
const sentinelOf = (value: any): string | undefined => value?._methodName;

/** Merge of setDoc(): maps field by field, everything else replaced. Only the server gives a `time`. */
export function mergeData(base: Data | undefined, data: Data, time?: Timestamp): Data {
  const result: Data = { ...base };
  for (const [key, value] of Object.entries(data)) {
    if (sentinelOf(value) === "deleteField") delete result[key];
    else if (time && sentinelOf(value) === "serverTimestamp") result[key] = time;
    else if (sentinelOf(value) === "increment") result[key] = (typeof result[key] === "number" ? result[key] : 0) + value._operand;
    else if (value && value.constructor === Object) result[key] = mergeData(result[key]?.constructor === Object ? result[key] : {}, value, time);
    else result[key] = value;
  }
  return result;
}

/** What data() gives: null while the server did not tell its time. */
const read = (data: Data): Data => Object.fromEntries(Object.entries(store(data)).map(([key, value]) => (
  [key, sentinelOf(value) === "serverTimestamp" ? null : value]
)));

export class FakeFirestore {
  /** The clock of the server, which has more digits than a Date. */
  serverTime = () => Date.now();
  /** In microseconds, by server: the devices that share it never see its time go back. */
  private static last = new WeakMap<Map<string, Data>, number>();
  protected now(): Timestamp {
    const time = Math.max(this.serverTime() * 1000, (FakeFirestore.last.get(this.server) ?? 0) + 1);
    FakeFirestore.last.set(this.server, time);
    return new Timestamp(Math.floor(time / 1e6), (time % 1e6) * 1000);
  }
  server = new Map<string, Data>();
  local = new Map<string, Data>();
  online = true;
  /** Set to make the server refuse writes. */
  writeError: Error | null = null;
  readError: Error | null = null;
  /** Documents sent by the server to getDocs(), per call. */
  serverReads: number[] = [];
  countQueries = 0;
  /** Documents that arrived from the server by listeners, and collections asked without any condition. */
  listenerReads = 0;
  wholeReads: string[] = [];
  /** Number of operations of each committed batch. */
  batches: number[] = [];
  private pending: { ops: [string, Data | null, boolean][]; undo: Map<string, Data | undefined>; resolve: () => void; reject: (e: Error) => void }[] = [];
  protected listeners = new Set<{ ref: Ref; next: (snap: any) => void; known: Map<string, Data> }>();
  private told = new WeakSet<object>();
  private nextId = 0;

  /** A change made by another device. */
  remoteSet(path: string, data: Data) { this.server.set(path, store(data)); }
  remoteDelete(path: string) { this.server.delete(path); }

  goOnline() {
    this.online = true;
    const queue = this.pending;
    this.pending = [];
    queue.forEach((write) => this.deliver(write));
  }

  /** The app was closed. */
  stopListeners() { this.listeners.clear(); }

  /** Sends to the listeners what changed on the server. */
  push() {
    for (const listener of this.listeners) {
      // Everything is sent for a query that starts, even what the device already has
      const isNew = !this.told.has(listener);
      this.told.add(listener);
      for (const [path, data] of this.select(this.server, listener.ref)) if (isNew || this.local.get(path) !== data) this.listenerReads++;
      this.pull(listener.ref);
      const now = new Map(this.select(this.local, listener.ref));
      const changes: any[] = [];
      now.forEach((data, path) => {
        if (listener.known.get(path) !== data)
          changes.push({ type: listener.known.has(path) ? "modified" : "added", doc: this.docSnap(path, data) });
      });
      listener.known.forEach((data, path) => {
        if (!now.has(path)) changes.push({ type: "removed", doc: this.docSnap(path, data) });
      });
      listener.known = now;
      const docs = [...now].map(([path, data]) => this.docSnap(path, data));
      listener.next({ docs, docChanges: () => changes, metadata: { fromCache: !this.online, hasPendingWrites: docs.some((d) => d.metadata.hasPendingWrites) } });
    }
  }

  protected isPending(path: string) {
    return this.pending.some((write) => write.ops.some(([p]) => p === path));
  }

  protected docSnap(path: string, data: Data | undefined, fromCache = false) {
    return {
      id: idOf(path), ref: { kind: "doc", id: idOf(path), path },
      exists: () => data !== undefined,
      data: () => data && read(data),
      metadata: { fromCache, hasPendingWrites: this.isPending(path) },
    };
  }

  protected select(source: Map<string, Data>, ref: Ref) {
    const found = [...source].filter(([path, data]) =>
      parentOf(path) === ref.path && ref.conditions.every((c) => c.match(data)));
    const { order, descending } = ref.conditions.find((c) => c.order) ?? {};
    // Between types, Firestore puts numbers before timestamps
    const rank = (value: any) => [value instanceof Timestamp ? 1 : 0, Number(value instanceof Timestamp ? value.toMillis() : value)];
    if (order) found.sort(([, a], [, b]) => {
      const [x, y] = [rank(a[order]), rank(b[order])];
      return (x[0] - y[0] || x[1] - y[1]) * (descending ? -1 : 1);
    });
    const cursor = ref.conditions.find((c) => c.after)?.after;
    const rest = !cursor || !order ? found : found.filter(([, data]) => {
      const [x, y] = [rank(data[order]), rank(cursor[order])];
      return (x[0] - y[0] || x[1] - y[1]) * (descending ? -1 : 1) > 0;
    });
    return rest.slice(0, ref.conditions.find((c) => c.limit)?.limit);
  }

  protected snapshot(ref: Ref, fromCache: boolean) {
    const docs = this.select(this.local, ref).map(([path, data]) => this.docSnap(path, data, fromCache));
    return { docs, size: docs.length, empty: docs.length === 0, metadata: { fromCache } };
  }

  /** Server result into the local cache, keeping pending writes. */
  protected pull(ref: Ref): number {
    const found = this.select(this.server, ref);
    const paths = new Set(found.map(([path]) => path));
    found.forEach(([path, data]) => { if (!this.isPending(path)) this.local.set(path, data); });
    this.select(this.local, ref).forEach(([path]) => {
      if (!paths.has(path) && !this.isPending(path)) this.local.delete(path);
    });
    return found.length;
  }

  private deliver(write: (typeof this.pending)[number]) {
    if (this.writeError) {
      write.undo.forEach((data, path) => data ? this.local.set(path, data) : this.local.delete(path));
      write.reject(this.writeError);
      return;
    }
    // A merge only takes the fields it has, over what the server has by then
    const time = this.now();
    write.ops.forEach(([path, data, merge]) => {
      if (data) this.server.set(path, mergeData(merge ? this.server.get(path) : undefined, data, time));
      else this.server.delete(path);
      const local = this.local.get(path);
      if (local && !this.isPending(path)) this.local.set(path, mergeData({}, local, time));
    });
    write.resolve();
  }

  protected write(ops: [string, Data | null, boolean][]): Promise<void> {
    const undo = new Map<string, Data | undefined>();
    const sent = ops.map(([path, data, merge]): [string, Data | null, boolean] => [path, data && store(data), merge]);
    sent.forEach(([path, data, merge]) => {
      if (!undo.has(path)) undo.set(path, this.local.get(path));
      const base = merge ? this.local.get(path) ?? this.server.get(path) ?? {} : {};
      if (data) this.local.set(path, mergeData(base, data));
      else this.local.delete(path);
    });
    return new Promise((resolve, reject) => {
      const write = { ops: sent, undo, resolve, reject };
      if (this.online) this.deliver(write);
      else this.pending.push(write);
    });
  }

  /** Replacement for the functions of the "firebase/firestore" module. */
  readonly api = {
    getFirestore: () => ({}),
    collection: (_db: unknown, path: string): Ref => ({ kind: "collection", path, conditions: [] }),
    doc: (parent: any, ...path: string[]): DocRef => {
      if (path.length > 0 && path.some((p) => !p)) throw new Error("Function doc() cannot be called with an empty path.");
      const id = path.length ? path.join("/") : `auto-${++this.nextId}`;
      const full = parent?.path ? `${parent.path}/${id}` : id;
      return { kind: "doc", id: idOf(full), path: full };
    },
    where: (field: string, op: string, value: any): Condition => ({
      match: (data) => {
        const test = (expected: any) => compare(data[field], store(expected));
        if (data[field] === undefined) return false;
        if (op === "in") return value.some((v: any) => test(v) === 0);
        const result = test(value);
        if (result === null) return false;
        if (op === "==") return result === 0;
        if (op === ">") return result > 0;
        if (op === ">=") return result >= 0;
        if (op === "<=") return result <= 0;
        throw new Error(`Operator not supported by the fake: ${op}`);
      },
    }),
    and: (...conditions: Condition[]): Condition => ({ match: (data) => conditions.every((c) => c.match(data)) }),
    or: (...conditions: Condition[]): Condition => ({ match: (data) => conditions.some((c) => c.match(data)) }),
    orderBy: (field: string, direction: "asc" | "desc" = "asc"): Condition =>
      ({ match: (data) => data[field] !== undefined, order: field, descending: direction === "desc" }),
    limit: (limit: number): Condition => ({ match: () => true, limit }),
    startAfter: (snapshot: { data: () => Data }): Condition => ({ match: () => true, after: snapshot.data() }),
    addDoc: async (ref: Ref, data: Data) => {
      const created = this.api.doc(ref);
      await this.write([[created.path, data, false]]);
      return created;
    },
    query: (ref: Ref, ...conditions: Condition[]): Ref =>
      ({ kind: "query", path: ref.path, conditions: [...ref.conditions, ...conditions] }),
    getDocs: async (ref: Ref) => {
      if (this.readError) throw this.readError;
      if (!this.online) return this.snapshot(ref, true);
      if (ref.conditions.length === 0) this.wholeReads.push(ref.path);
      this.serverReads.push(this.pull(ref));
      return this.snapshot(ref, false);
    },
    getDocsFromCache: async (ref: Ref) => this.snapshot(ref, true),
    getDoc: async (ref: DocRef) => {
      if (this.readError) throw this.readError;
      if (this.online && !this.isPending(ref.path)) {
        const data = this.server.get(ref.path);
        if (data) this.local.set(ref.path, data); else this.local.delete(ref.path);
      }
      return this.docSnap(ref.path, this.local.get(ref.path), !this.online);
    },
    getDocFromCache: async (ref: DocRef) => {
      if (!this.local.has(ref.path)) throw new Error("Failed to get document from cache.");
      return this.docSnap(ref.path, this.local.get(ref.path), true);
    },
    getCountFromServer: async (ref: Ref) => {
      this.countQueries++;
      const count = this.select(this.server, ref).length;
      return { data: () => ({ count }) };
    },
    setDoc: async (ref: DocRef, data: Data, options: { merge?: boolean } = {}) =>
      this.write([[ref.path, data, Boolean(options.merge)]]),
    deleteDoc: async (ref: DocRef) => this.write([[ref.path, null, false]]),
    writeBatch: () => {
      const ops: [string, Data | null, boolean][] = [];
      return {
        set: (ref: DocRef, data: Data, options: { merge?: boolean } = {}) => { ops.push([ref.path, data, Boolean(options.merge)]); },
        delete: (ref: DocRef) => { ops.push([ref.path, null, false]); },
        commit: async () => {
          this.batches.push(ops.length);
          return this.write(ops);
        },
      };
    },
    /** Online only, over what the server has; the local cache learns it on the next read. */
    runTransaction: async (_db: unknown, update: (transaction: any) => Promise<any>): Promise<any> => {
      if (!this.online) throw new Error("unavailable");
      const writes: [string, Data][] = [];
      const time = this.now();
      const read = new Map<string, Data | undefined>();
      const result = await update({
        get: async (ref: DocRef) => {
          read.set(ref.path, this.server.get(ref.path));
          return this.docSnap(ref.path, this.server.get(ref.path));
        },
        set: (ref: DocRef, data: Data, options: { merge?: boolean } = {}) => {
          const written = writes.filter(([path]) => path === ref.path).pop()?.[1] ?? this.server.get(ref.path);
          writes.push([ref.path, mergeData(options.merge ? written : undefined, store(data), time)]);
        },
      });
      // As the server does: starts again when something it read changed meanwhile
      if ([...read].some(([path, data]) => this.server.get(path) !== data)) return this.api.runTransaction(_db, update);
      if (this.writeError) throw this.writeError;
      if (writes.length > 0) this.batches.push(writes.length);
      writes.forEach(([path, data]) => this.server.set(path, data));
      return result;
    },
    onSnapshot: (ref: Ref, options: any, callback?: (snap: any) => void) => {
      const listener = { ref, next: callback && typeof options !== "function" ? callback : options, known: new Map<string, Data>() };
      if (ref.conditions.length === 0) this.wholeReads.push(ref.path);
      this.listeners.add(listener);
      return () => { this.listeners.delete(listener); };
    },
  };
}
