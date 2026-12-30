import type { Timestamp } from "firebase/firestore";
import { Data, DocRef, FakeFirestore, mergeData, Ref, store } from "./fakeFirestore";

type Operation = [path: string, data: Data | null, merge: boolean];
type Write = { operations: Operation[]; resolve: () => void };
type Listener = { ref: Ref; next: (snap: any) => void; known: Map<string, Data>; metadata?: string };

const apply = (base: Data | undefined, [, data, merge]: Operation, time?: Timestamp) => (
  data ? mergeData(merge ? base : undefined, data, time) : undefined
);
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One of several devices over the same server. As in the SDK, each has its own cache and its
 * own queue of writes, which are applied to what the server has when they get there, and the
 * listeners only learn from the server when sync() is called.
 */
export class FakeDevice extends FakeFirestore {
  readonly storage = new Map<string, string>();
  /** What the server sent, without the writes of the queue. */
  private received = new Map<string, Data>();
  private queue: Write[] = [];
  private isLive = false;
  private created = 0;

  constructor(readonly name: string, server: Map<string, Data>) {
    super();
    this.server = server;
    const { doc } = this.api;
    Object.assign(this.api, {
      doc: (parent: any, ...path: string[]) => doc(parent, ...(path.length > 0 ? path : [`${name}-${++this.created}`])),
      getDoc: async ({ path }: DocRef) => {
        if (this.online) this.receive(path);
        return this.docSnap(path, this.local.get(path), !this.online);
      },
      getDocs: async (ref: Ref) => {
        if (this.online) this.pull(ref);
        return this.snapshot(ref, !this.online);
      },
      getCountFromServer: async (ref: Ref) => {
        if (!this.online) throw new Error("unavailable");
        const count = this.select(this.server, ref).length;
        return { data: () => ({ count }) };
      },
      onSnapshot: (ref: Ref, _options: unknown, next: Listener["next"]) => {
        const listener: Listener = { ref, next, known: new Map() };
        this.listeners.add(listener);
        setTimeout(() => { if (this.listeners.has(listener)) this.emit(listener); }, 0);
        return () => { this.listeners.delete(listener); };
      },
    });
  }

  /** The app was closed: memory and listeners are gone, cache and queue stay. */
  close() {
    this.listeners.clear();
    this.isLive = false;
  }

  /** @param isNoticed whether the listeners already know. */
  disconnect(isNoticed: boolean) {
    this.online = false;
    if (!isNoticed) return;
    this.isLive = false;
    this.emitAll();
  }

  connect() {
    this.online = true;
    this.send();
  }

  /** The listeners get what is on the server, and the answers have time to be handled. */
  async sync() {
    for (let i = 0; i < 2; i++) {
      if (this.online) {
        this.isLive = true;
        this.listeners.forEach(({ ref }) => this.pull(ref));
        this.emitAll();
      }
      await wait(6);
    }
  }

  protected override isPending(path: string): boolean {
    return (this.queue ?? []).some(({ operations }) => operations.some(([changed]) => changed === path));
  }

  protected override pull(ref: Ref): number {
    const found = this.select(this.server, ref);
    const paths = new Set([...found, ...this.select(this.local, ref)].map(([path]) => path));
    paths.forEach((path) => this.receive(path));
    return found.length;
  }

  protected override write(operations: Operation[]): Promise<void> {
    return new Promise((resolve) => {
      this.queue.push({ operations: operations.map(([path, data, merge]) => [path, data && store(data), merge]), resolve });
      operations.forEach(([path]) => this.refresh(path));
      setTimeout(() => this.emitAll(), 0);
      setTimeout(() => { if (this.online) this.send(); }, 1);
    });
  }

  private send() {
    for (let write = this.queue[0]; write; write = this.queue[0]) {
      const time = this.now();
      for (const operation of write.operations) {
        const [path] = operation;
        const data = apply(this.server.get(path), operation, time);
        if (data) this.server.set(path, data);
        else this.server.delete(path);
      }
      this.queue.shift();
      write.operations.forEach(([path]) => this.receive(path));
      write.resolve();
    }
    this.emitAll();
  }

  private receive(path: string) {
    const data = this.server.get(path);
    if (data) this.received.set(path, data);
    else this.received.delete(path);
    this.refresh(path);
  }

  /** The cache shows what was received with the queue over it. */
  private refresh(path: string) {
    let data = this.received.get(path);
    for (const { operations } of this.queue)
      for (const operation of operations) if (operation[0] === path) data = apply(data, operation);
    if (data) this.local.set(path, data);
    else this.local.delete(path);
  }

  private emitAll() {
    [...this.listeners].forEach((listener) => this.emit(listener));
  }

  private emit(listener: Listener) {
    const now = new Map(this.select(this.local, listener.ref));
    const isSame = (a?: Data, b?: Data) => JSON.stringify(a) === JSON.stringify(b);
    const changes: any[] = [];
    now.forEach((data, path) => {
      if (isSame(listener.known.get(path), data)) return;
      changes.push({ type: listener.known.has(path) ? "modified" : "added", doc: this.docSnap(path, data) });
    });
    listener.known.forEach((data, path) => {
      if (!now.has(path)) changes.push({ type: "removed", doc: this.docSnap(path, data) });
    });
    const docs = [...now].map(([path, data]) => this.docSnap(path, data));
    const metadata = { fromCache: !this.isLive, hasPendingWrites: docs.some((item) => item.metadata.hasPendingWrites) };
    const isKnown = listener.metadata === JSON.stringify(metadata);
    listener.known = now;
    listener.metadata = JSON.stringify(metadata);
    if (changes.length > 0 || !isKnown) listener.next({ docs, docChanges: () => changes, metadata });
  }
}
