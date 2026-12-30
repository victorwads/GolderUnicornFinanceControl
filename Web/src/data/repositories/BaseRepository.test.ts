import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { webcrypto } from "crypto";
import { FakeFirestore } from "./testing/fakeFirestore";

const holder = vi.hoisted(() => ({ fake: null as any }));
vi.mock("firebase/firestore", async (original) => {
  const api = new Proxy({} as any, { get: (_, name) => holder.fake.api[name] });
  const names = ["getFirestore", "collection", "doc", "where", "or", "query", "getDocs", "getDocsFromCache", "getDoc",
    "getDocFromCache", "getCountFromServer", "setDoc", "deleteDoc", "writeBatch", "onSnapshot",
    "orderBy", "limit", "addDoc", "runTransaction", "and"];
  return {
    ...(await original<object>()),
    ...Object.fromEntries(names.map((name) => [name, (...args: any[]) => api[name](...args)])),
  };
});
vi.mock("./ResourcesUseRepositoryShared", () => ({ addResourceUse: vi.fn() }));

import { arrayUnion, deleteField, increment } from "firebase/firestore";
import BaseRepository from "./BaseRepository";
import RepositoryWithCrypt from "./RepositoryWithCrypt";
import { addWriteRejectionListener } from "./writeRejections";
import { checkLocalCache, endSession } from "./userDocument";
import { DocumentModel } from "../models/DocumentModel";
import Encryptor from "../crypt/Encryptor";

/** As the start of the app does, before anything uses the repositories. */
async function newSession() {
  endSession();
  await checkLocalCache("u");
}
const DAY = 24 * 60 * 60 * 1000;
class Item extends DocumentModel {
  constructor(id = "", public value?: number, name?: string, public group?: string) {
    super(id);
    this.name = name;
  }
}
class Plain extends BaseRepository<Item> {
  constructor() { super("Item", "Users/{userId}/Items", Item); }
  protected override getAtomicKey(model: Item) { return model.group; }
}
class Secret extends RepositoryWithCrypt<Item> {
  constructor() { super("Secret", "Users/{userId}/Secrets", Item); }
}

let fake: FakeFirestore;
let encryptor: Encryptor;
const path = (id: string) => `Users/u/Items/${id}`;
const secretPath = (id: string) => `Users/u/Secrets/${id}`;
const flush = () => new Promise((resolve) => setTimeout(resolve, 20));
const ids = (items: Item[]) => items.map((item) => item.id).sort();
const setOnline = (online: boolean) => {
  Object.defineProperty(navigator, "onLine", { value: online, configurable: true });
  if (online) fake.goOnline();
  else fake.online = false;
};

/** A new app start on the same device: same disk cache, empty memory. */
async function open(): Promise<Plain> {
  const repo = new Plain();
  await repo.reset("u");
  return repo;
}
async function openSecret(): Promise<Secret> {
  const repo = new Secret();
  repo.config(encryptor);
  await repo.reset("u");
  return repo;
}

beforeEach(async () => {
  if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
  localStorage.clear();
  fake = holder.fake = new FakeFirestore();
  setOnline(true);
  encryptor = new Encryptor(1);
  await encryptor.initWithPass("password");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("sync cursor", () => {
  it("finds a remote change older than a local write", async () => {
    await (await open()).getAll();
    const remoteTime = new Date(Date.now() - 60_000);
    const repo = await open();
    await repo.saveAll([new Item("mine", 1)]);
    fake.remoteSet(path("theirs"), { value: 2, _updatedAt: remoteTime });

    expect(ids(await (await open()).getAll())).toEqual(["mine", "theirs"]);
  });

  it("is not moved by a document from a clock in the future", async () => {
    fake.remoteSet(path("future"), { _updatedAt: new Date(Date.now() + 300 * DAY) });
    await (await open()).getAll();
    fake.remoteSet(path("later"), { _updatedAt: new Date() });

    expect(ids(await (await open()).getAll())).toEqual(["future", "later"]);
  });

  it("reads only the overlap window after the first sync", async () => {
    for (let i = 0; i < 50; i++) fake.remoteSet(path(`old${i}`), { _updatedAt: new Date(Date.now() - 90 * DAY) });
    await (await open()).getAll();
    fake.remoteSet(path("new"), { _updatedAt: new Date() });

    expect(await (await open()).getAll()).toHaveLength(51);
    expect(fake.serverReads).toEqual([50, 1]);
  });

  it("reads an import again only once, and still finds late changes", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-07-20T12:00:00") });
    const at = (hours: number) => new Date(new Date("2026-07-20T12:00:00").getTime() + hours * 3_600_000);
    for (let i = 0; i < 100; i++) fake.remoteSet(path(`i${i}`), { _updatedAt: at(0) });
    await (await open()).getAll();
    const reads: number[] = [];
    for (const hours of [3, 6, 12, 25, 28]) {
      vi.setSystemTime(at(hours));
      fake.serverReads = [];
      await (await open()).getAll();
      reads.push(fake.serverReads.reduce((a, b) => a + b, 0));
    }
    // The first time it still falls in the short overlap, as it had just been made
    // Nor on the next day: the server tells that there is nothing else
    expect(reads).toEqual([100, 0, 0, 0, 0]);

    // Made two days before by a device that was offline until now
    vi.setSystemTime(at(72));
    fake.remoteSet(path("late"), { _updatedAt: at(24) });
    expect(ids(await (await open()).getAll())).toContain("late");
  });

  it("reads everything when the browser erased the documents, even if a recent change arrives", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-07-20T12:00:00") });
    for (const id of ["a", "b"]) fake.remoteSet(path(id), { _updatedAt: new Date("2026-07-01") });
    await (await open()).getAll();
    fake.local.clear();
    fake.remoteSet(path("recent"), { _updatedAt: new Date("2026-07-20T11:00:00") });
    await newSession();
    expect(ids(await (await open()).getAll())).toEqual(["a", "b", "recent"]);
  });

  it("forgets what another device deleted, when it deletes everything", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-07-20T12:00:00") });
    const day = (count: number) => vi.setSystemTime(new Date("2026-07-20T12:00:00").getTime() + count * DAY);
    const other = new FakeFirestore();
    const storage = new Map<string, string>();
    /** The other device has its own cache and its own record, over the same server. */
    const swap = () => {
      const here = new Map(Object.entries({ ...localStorage }));
      localStorage.clear();
      storage.forEach((value, key) => localStorage.setItem(key, value));
      storage.clear();
      here.forEach((value, key) => storage.set(key, value as string));
      [fake.local, other.local] = [other.local, fake.local];
    };
    await (await open()).saveAll([new Item("a", 1), new Item("b", 2)]);
    day(1);
    expect(ids(await (await open()).getAll())).toEqual(["a", "b"]);
    swap();
    day(2);
    const deleting = await open();
    await deleting.deleteAll();
    await deleting.saveAll([new Item("c", 3)]);
    swap();
    for (const count of [3, 4]) {
      day(count);
      fake.serverReads = [];
      const repo = await open();
      expect(ids(await repo.getAll())).toEqual(["c"]);
      // The first finds the mark and reads what there is. After that, nothing new
      expect(fake.serverReads).toEqual(count === 3 ? [2, 2] : [0]);
    }
  });

  it("does a full sync when the disk cache was dropped but the cursor was not", async () => {
    fake.remoteSet(path("old"), { _updatedAt: new Date(Date.now() - 90 * DAY) });
    await (await open()).getAll();
    fake.local.clear();
    await newSession();

    expect(ids(await (await open()).getAll())).toEqual(["old"]);
  });

  it("does not advance the cursor with an offline answer", async () => {
    setOnline(false);
    await (await open()).getAll();
    expect(Object.keys(localStorage)).toEqual([]);
  });

  it("publishes what a later sync brings", async () => {
    const repo = await open();
    await repo.getAll();
    fake.remoteSet(path("new"), { _updatedAt: new Date() });
    const listener = vi.fn();
    repo.addUpdatedEventListenner(listener);
    await repo.getAll();
    await flush();
    expect(ids(repo.getCache())).toEqual(["new"]);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("finds encrypted documents whichever way _updatedAt was stored", async () => {
    const repo = await openSecret();
    await repo.set(new Item("timestamp", 1));
    await repo.getAll();
    const plain = { value: 5, _updatedAt: new Date() };
    fake.remoteSet(secretPath("number"), await encryptor.encrypt(plain));
    fake.remoteSet(secretPath("date"), { ...(await encryptor.encrypt(plain)), _updatedAt: new Date() });

    expect(ids(await (await openSecret()).getAll())).toEqual(["date", "number", "timestamp"]);
    expect(fake.serverReads).toHaveLength(2);
  });
});

describe("showing what is on the device first", () => {
  it("does not wait for the server, and tells the listeners when it answers", async () => {
    fake.remoteSet(path("a"), { value: 1, _updatedAt: new Date() });
    await (await open()).getAll();
    fake.remoteSet(path("b"), { value: 2, _updatedAt: new Date() });
    let answer = () => {};
    const getDocs = fake.api.getDocs;
    fake.api.getDocs = async (ref) => { await new Promise<void>((resolve) => { answer = resolve; }); return getDocs(ref); };

    const repo = await open();
    const listener = vi.fn();
    repo.addUpdatedEventListenner(listener);
    await repo.waitUntilLocal();
    expect(ids(repo.getCache())).toEqual(["a"]);
    expect(repo.isReady).toBe(false);
    await flush();
    listener.mockClear();
    answer();
    await repo.waitUntilReady();
    await flush();
    expect(ids(repo.getCache())).toEqual(["a", "b"]);
    expect(listener).toHaveBeenCalled();
  });

  it("waits for the server when there is nothing here, or the browser erased it", async () => {
    fake.remoteSet(path("a"), { value: 1, _updatedAt: new Date() });
    const first = await open();
    await first.waitUntilLocal();
    expect(ids(first.getCache())).toEqual(["a"]);
    fake.local.clear();
    await newSession();
    const second = await open();
    await second.waitUntilLocal();
    expect(ids(second.getCache())).toEqual(["a"]);
  });
});

describe("memory cache", () => {
  it("hides an item after a soft delete, without changing the object callers hold", async () => {
    const repo = await open();
    const item = new Item("a", 1);
    await repo.set(item);
    await repo.delete("a");
    expect(repo.getCache()).toEqual([]);
    expect(repo.getCache(true)).toHaveLength(1);
    expect(repo.getCache(true)[0]).toBeInstanceOf(Item);
    expect(item._deletedAt).toBeUndefined();
  });

  it("keeps entries that never came from Firestore in a full sync", async () => {
    const repo = await open();
    (repo as any).addToCache(new Item("built-in"));
    await repo.getAll();
    expect(ids(repo.getCache())).toEqual(["built-in"]);
  });

  it("loads after a hard delete made before the first read", async () => {
    fake.remoteSet(path("other"), { _updatedAt: new Date() });
    const repo = await open();
    await repo.set(new Item("a", 1));
    await repo.delete("a", false);
    await repo.waitUntilReady();
    expect(repo.isReady).toBe(true);
    expect(ids(repo.getCache())).toEqual(["other"]);
  });

  it("tries again after a failed load", async () => {
    const repo = await open();
    fake.readError = new Error("unavailable");
    await expect(repo.waitUntilReady()).rejects.toThrow("unavailable");
    fake.readError = null;
    await repo.waitUntilReady();
    expect(repo.isReady).toBe(true);
  });

  it("calls listeners after the changes are decrypted", async () => {
    const repo = await openSecret();
    const seen: string[][] = [];
    repo.addUpdatedEventListenner((r) => seen.push(ids(r.getCache())));
    fake.remoteSet(secretPath("a"), await encryptor.encrypt({ name: "x", _updatedAt: new Date() }));
    fake.push();
    await flush();
    expect(seen).toEqual([["a"]]);
  });

  it("does not let a slow old snapshot replace a newer write", async () => {
    const repo = await openSecret();
    repo.addUpdatedEventListenner(() => {});
    fake.remoteSet(secretPath("a"), await encryptor.encrypt({ name: "old", _updatedAt: new Date() }));
    let release = () => {};
    const decrypt = encryptor.decrypt.bind(encryptor);
    vi.spyOn(encryptor, "decrypt").mockImplementationOnce(async (data: any) => {
      await new Promise<void>((resolve) => { release = resolve; });
      return decrypt(data);
    });
    fake.push();
    await repo.set(new Item("a", 1, "new"));
    release();
    await flush();
    expect(repo.getLocalById("a")?.name).toBe("new");
  });

  it("keeps the other fields in memory after a partial merge", async () => {
    const repo = await open();
    await repo.set(new Item("a", 7, "before"));
    await repo.set(new Item("a", undefined, "after"), true);
    expect(repo.getLocalById("a")).toMatchObject({ value: 7, name: "after" });
  });
});

describe("writes", () => {
  it("set() and delete() return offline, and the data reaches the server later", async () => {
    const repo = await open();
    setOnline(false);
    await repo.set(new Item("a", 1));
    const created = new Item("", 2);
    await repo.set(created);
    expect(created.id).not.toBe("");
    await expect(repo.delete("a")).resolves.toBe("pending");
    expect(ids(repo.getCache())).toEqual([created.id]);
    expect(fake.server.size).toBe(0);
    setOnline(true);
    expect(fake.server.size).toBe(2);
  });

  it("restores the memory cache and warns when a queued write is refused", async () => {
    const repo = await open();
    await repo.set(new Item("a", 1));
    const rejected = vi.fn();
    repo.addWriteRejectedListener(rejected);
    const anywhere = vi.fn();
    const stop = addWriteRejectionListener(anywhere);
    setOnline(false);
    await expect(repo.saveAll([new Item("a", 2), new Item("b", 3)])).resolves.toBe("pending");
    expect(repo.getLocalById("a")?.value).toBe(2);
    fake.writeError = new Error("permission-denied");
    setOnline(true);
    await flush();
    expect(repo.getLocalById("a")?.value).toBe(1);
    expect(repo.getLocalById("b")).toBeUndefined();
    expect(rejected).toHaveBeenCalledWith(["a", "b"], fake.writeError);
    expect(anywhere).toHaveBeenCalledWith({ entityName: "Item", ids: ["a", "b"], error: fake.writeError });
    stop();
  });

  it("does not wait forever when the server does not answer", async () => {
    const repo = await open();
    fake.online = false;
    vi.useFakeTimers();
    const write = repo.saveAll([new Item("a", 1)]);
    await vi.advanceTimersByTimeAsync(6000);
    await expect(write).resolves.toBe("pending");
  });

  it("rejects and leaves the memory cache alone when the server refuses", async () => {
    const repo = await open();
    fake.writeError = new Error("permission-denied");
    await expect(repo.saveAll([new Item("a", 1)])).rejects.toThrow("permission-denied");
    await expect(repo.set(new Item("b", 1))).rejects.toThrow("permission-denied");
    await expect(repo.deleteAll()).resolves.toBeUndefined();
    expect(repo.getCache()).toEqual([]);
  });

  it("splits large sets in batches", async () => {
    const repo = await open();
    await repo.saveAll(Array.from({ length: 1001 }, (_, i) => new Item(`i${i}`, i)));
    expect(fake.batches).toEqual([400, 400, 201]);
    await repo.deleteAll();
    // One more in each: what tells it to the other devices
    expect(fake.batches.slice(3)).toEqual([401, 401, 202]);
    expect([...fake.server.keys()]).toEqual([path("_wiped")]);
    expect(repo.getCache()).toEqual([]);
  });

  it("creates ids and keeps related models in the same batch", async () => {
    const repo = await open();
    const models = Array.from({ length: 399 }, (_, i) => new Item(`i${i}`, i));
    const pair = [new Item("", 1, "source", "t"), new Item("", -1, "target", "t")];
    await repo.saveAll([...models, ...pair]);
    expect(fake.batches).toEqual([399, 2]);
    expect(pair[0].id).toBeTruthy();
    expect(pair[1].id).toBeTruthy();
    expect(pair[0].id).not.toBe(pair[1].id);
    expect(repo.getLocalById(pair[1].id)).toBe(pair[1]);
  });

  it("deletes several ids in one batch and merges partial models", async () => {
    const repo = await open();
    await repo.saveAll([new Item("a", 1, "x"), new Item("b", 2)]);
    await repo.saveAll([new Item("a", undefined, "y")], { merge: true });
    expect(repo.getLocalById("a")).toMatchObject({ value: 1, name: "y" });
    await expect(repo.deleteMany(["a", "b"])).resolves.toBe("synced");
    expect(fake.batches).toEqual([2, 1, 2]);
    expect(repo.getCache()).toEqual([]);
  });
});

describe("documents under an older key", () => {
  // Written by the code before the per-version keys (commit 6af2bfe), with the uid "user-1"
  const LEGACY = {"name":"$O5nzVmDsSccWkpBYs:9Nziruhr8sQ4L/mX0TwESMAjqcJ+8UQFnIQ8OA==","initialBalance":404049,"archived":36505025142,"opened":7039748162543,"tags":["$OyNzpHV/YbPOkmCWb:Ac+uNRkEeM+wi8kgeawkIHI=","$OpdFqNwNiA6NMRWVA:L9SH04Mxlm9iwEEsF9r/gYQ="],"_updatedAt":7039748162543,"nested":{"amount":-46951,"note":"$OVwcMSxYNHmueiMEc:GvHk6dK9msvgHic8izaNVJ5S","encrypted":true},"encrypted":true};
  const OTHER_KEY = {"name":"$OpvN61z9kOmvyIfgQ:AofAgXkZgLlrnfJO54HGRGxlC6fsND8kbp1IMA==","initialBalance":455249,"archived":365070047602,"opened":7039748213743,"tags":["$OK4jF4YwfbfYEFzCr:eojK+lwHY8h5gsDy+1QNXU4=","$O7+Jkr5S9wCX2/wfs:QWX5+JkxhGZdr+QUr/+EqN4="],"_updatedAt":7039748213743,"nested":{"amount":4249,"note":"$OZE3M3XvlhxJM5X0J:7k2XYl3mNVpRVZ8dj6CPfv6J","encrypted":true},"encrypted":true};
  const CONTENT = {
    name: "Conta antiga", initialBalance: 100.5, archived: true, opened: new Date("2025-10-08T15:24:00.123Z"),
    tags: ["a", "b"], nested: { amount: -12.25, note: "é" },
  };
  const read = async (id = "old") => encryptor.decrypt(fake.server.get(secretPath(id))!);
  /** Loaded in memory and in the local cache, without the queue having run. */
  const cached = (id: string, data: any) => { fake.remoteSet(secretPath(id), data); fake.local.set(secretPath(id), fake.server.get(secretPath(id))!); };

  beforeEach(async () => { await encryptor.initWithPass("user-1", true); });

  it.each(["set", "saveAll"])("keeps every field in a partial %s", async (method) => {
    cached("old", LEGACY);
    const repo: any = await openSecret();
    if (method === "set") await repo.set({ id: "old", name: "Nova" }, true);
    else await repo.saveAll([{ id: "old", name: "Nova" }], { merge: true });
    expect(await read()).toMatchObject({ ...CONTENT, name: "Nova" });
    expect(fake.server.get(secretPath("old"))!.encrypted).toBe(1);
    expect(repo.getLocalById("old")).toMatchObject({ ...CONTENT, name: "Nova" });
    expect(fake.batches).toEqual([2]);
  });

  it("keeps every field when deleting, offline and for plain documents", async () => {
    cached("old", LEGACY);
    cached("plain", { ...CONTENT, _updatedAt: new Date() });
    const repo = await openSecret();
    setOnline(false);
    await repo.deleteMany(["old", "plain"]);
    setOnline(true);
    expect(await read("old")).toMatchObject({ ...CONTENT, _deletedAt: expect.any(Date) });
    expect(await read("plain")).toMatchObject({ ...CONTENT, _deletedAt: expect.any(Date) });
  });

  it("reads from the server a document this device does not have", async () => {
    fake.remoteSet(secretPath("old"), LEGACY);
    await (await openSecret()).set({ id: "old", name: "Nova" }, true);
    expect(await read()).toMatchObject({ ...CONTENT, name: "Nova" });

    fake.remoteSet(secretPath("unseen"), LEGACY);
    setOnline(false);
    await expect((await openSecret()).set({ id: "unseen", name: "x" }, true)).rejects.toThrow("not on this device");
  });

  it("starts from the newest version on the server", async () => {
    cached("old", LEGACY);
    fake.remoteSet(secretPath("old"), await encryptor.encrypt({ ...CONTENT, initialBalance: 7, _updatedAt: new Date() }));
    await (await openSecret()).set({ id: "old", name: "Nova" }, true);
    expect(await read()).toMatchObject({ ...CONTENT, name: "Nova", initialBalance: 7 });
  });

  it("refuses to change what it cannot decrypt, and never queues it", async () => {
    cached("bad", OTHER_KEY);
    const before = fake.server.get(secretPath("bad"));
    const repo = await openSecret();
    await expect(repo.set({ id: "bad", name: "x" }, true)).rejects.toThrow("was not changed");
    await expect(repo.delete("bad")).rejects.toThrow("was not changed");
    await repo.getAll();
    await flush();
    expect(fake.server.get(secretPath("bad"))).toBe(before);
    expect(fake.batches).toEqual([]);
  });

  it("refuses to replace it by id, whether or not it is in memory, unless in a restore", async () => {
    cached("bad", OTHER_KEY);
    const before = fake.server.get(secretPath("bad"));
    for (const load of [false, true]) {
      const repo = await openSecret();
      if (load) await repo.getAll();
      await expect(repo.set(new Item("bad", 1, "Nova"))).rejects.toThrow("was not changed");
      expect(fake.server.get(secretPath("bad"))).toBe(before);
    }
    await (await openSecret()).saveAll([new Item("bad", 1, "Do backup")]);
    expect(await read("bad")).toMatchObject({ name: "Do backup" });
  });

  it("removes a field and refuses operations on encrypted values", async () => {
    cached("old", LEGACY);
    const repo = await openSecret();
    await repo.set({ id: "old", tags: deleteField() }, true);
    const { tags, ...others } = CONTENT;
    const stored = await read();
    expect(stored).toMatchObject(others);
    expect(stored).not.toHaveProperty("tags");
    await expect(repo.set({ id: "old", initialBalance: increment(1) }, true)).rejects.toThrow("not possible");
    await expect(repo.set({ id: "old", tags: arrayUnion("c") }, true)).rejects.toThrow("not possible");
  });

  it("re-encrypts after reading, without undoing an edit made meanwhile", async () => {
    fake.remoteSet(secretPath("old"), LEGACY);
    fake.remoteSet(secretPath("edited"), LEGACY);
    const repo = await openSecret();
    const run = fake.api.runTransaction;
    fake.api.runTransaction = async (db, update) => {
      fake.api.runTransaction = run;
      await repo.set({ id: "edited", name: "Editada aqui" }, true);
      return run(db, update);
    };
    await repo.getAll();
    await vi.waitFor(() => expect(fake.server.get(secretPath("old"))!.encrypted).toBe(1));
    expect(await read("old")).toMatchObject(CONTENT);
    expect(await read("edited")).toMatchObject({ ...CONTENT, name: "Editada aqui" });
  });
});

describe("encryption", () => {
  it("encrypts every plain document found, over several batches", async () => {
    for (let i = 0; i < 450; i++) fake.remoteSet(secretPath(`i${i}`), { value: i, _updatedAt: new Date() });
    await (await openSecret()).getAll();
    await vi.waitFor(() =>
      expect([...fake.server.values()].filter((data) => data.encrypted === 1)).toHaveLength(450), 5000);
    expect(fake.batches).toEqual([100, 100, 100, 100, 50]);
  });

  it("tries again to encrypt after a refused batch", async () => {
    fake.remoteSet(secretPath("a"), { value: 1, _updatedAt: new Date() });
    const repo = await openSecret();
    fake.writeError = new Error("unavailable");
    await repo.getAll();
    await flush();
    fake.writeError = null;
    await repo.getAll();
    await flush();
    expect(fake.server.get(secretPath("a"))?.encrypted).toBe(1);
  });

  it("filters by text, boolean, date and list", async () => {
    const repo = await openSecret();
    const a: any = new Item("a", 1, "ana");
    a.archived = true;
    a.day = new Date(2026, 1, 1);
    const b: any = new Item("b", 2, "bia");
    b.archived = false;
    await repo.saveAll([a, b]);
    expect(ids(await repo.getAll({ name: "ana" }))).toEqual(["a"]);
    expect(ids(await repo.getAll({ archived: false } as any))).toEqual(["b"]);
    expect(ids(await repo.getAll({ day: new Date(2026, 1, 1) } as any))).toEqual(["a"]);
    expect(ids(await repo.getAll({ value: [1, 2] } as any))).toEqual(["a", "b"]);
    expect((await repo.getAllRaw({ name: "bia" })).map((item) => item.id)).toEqual(["b"]);
  });

  it("never writes back what it could not decrypt", async () => {
    const other = new Encryptor(1);
    await other.initWithPass("another password");
    fake.remoteSet(secretPath("a"), await other.encrypt({ name: "x", value: 3, _updatedAt: new Date() }));
    const before = fake.server.get(secretPath("a"));
    const repo = await openSecret();
    const [item] = await repo.getAll();
    await expect(repo.saveAll([item])).rejects.toThrow("could not be decrypted");
    expect(fake.server.get(secretPath("a"))).toBe(before);
  });
});
