import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { webcrypto } from "crypto";
import { FakeFirestore } from "./testing/fakeFirestore";

const holder = vi.hoisted(() => ({ fake: null as any }));
vi.mock("firebase/firestore", async (original) => {
  const api = new Proxy({} as any, { get: (_, name) => holder.fake.api[name] });
  const names = ["getFirestore", "collection", "doc", "where", "or", "query", "getDocs", "getDocsFromCache", "getDoc",
    "getDocFromCache", "getCountFromServer", "setDoc", "deleteDoc", "writeBatch", "onSnapshot", "runTransaction", "and", "limit", "orderBy"];
  return {
    ...(await original<object>()),
    ...Object.fromEntries(names.map((name) => [name, (...args: any[]) => api[name](...args)])),
  };
});
vi.mock("./ResourcesUseRepositoryShared", () => ({ addResourceUse: vi.fn() }));
vi.mock(".", () => ({ default: () => ({}) }));

import { AccountsRegistry } from "@models";
import { Timestamp } from "firebase/firestore";
import AccountTransactionsRepository from "./AccountTransactionsRepository";
import { checkLocalCache, endSession } from "./userDocument";
import BalanceCacheRepository from "./BalanceCacheRepository";
import { ALL_TIME, addRange, findMissing } from "./coverage";
import { toFinancialMonth } from "./financialMonth";
import CreditCardsRegistryRepository from "./CreditCardsRegistryRepository";
import FinancialMonthPeriod, { Month } from "../utils/FinancialMonthPeriod";
import Encryptor from "../crypt/Encryptor";

const NOW = new Date("2026-07-20T12:00:00");
const OLD = new Date("2020-01-01T00:00:00");
let fake: FakeFirestore;
let current: Encryptor;
let legacy: Encryptor;

const path = (id: string) => `Users/u/AccountsRegistries/${id}`;
const period = new FinancialMonthPeriod(1);
const month = (key: string) => period.getMonthPeriod(Month.fromKey(key as any));
const content = (day: string | null, extra: object = {}) =>
  ({ accountId: "a", value: 1, ...(day && { date: new Date(`${day}T12:00:00`) }), _updatedAt: OLD, ...extra });
const put = async (id: string, day: string | null, extra: object = {}) => fake.remoteSet(path(id), await current.encrypt(content(day, extra)));
const flush = () => new Promise((resolve) => setTimeout(resolve, 10));
const ids = (items: { id: string }[]) => items.map(({ id }) => id).sort();
const setOnline = (online: boolean) => {
  Object.defineProperty(navigator, "onLine", { value: online, configurable: true });
  if (online) fake.goOnline(); else fake.online = false;
};
/** As the start of the app does, before anything uses the repositories. */
async function newSession() {
  endSession();
  await checkLocalCache("u");
}
/** A new start of the app on the same device. */
async function open(): Promise<AccountTransactionsRepository> {
  const repo = new AccountTransactionsRepository(new BalanceCacheRepository("u", current));
  repo.config(current);
  await repo.reset("u");
  return repo;
}
async function walked(repo: AccountTransactionsRepository, method: "walk" | "walkLocal" = "walkLocal", options = {}) {
  const parts: string[][] = [];
  const result = await repo[method](options, (items) => { parts.push(items.map(({ id }) => id)); });
  return { result, visited: parts.flat(), parts };
}

beforeEach(async () => {
  if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  localStorage.clear();
  fake = holder.fake = new FakeFirestore();
  setOnline(true);
  legacy = new Encryptor(true);
  await legacy.initWithPass("u");
  current = new Encryptor(1);
  await current.initWithPass("u", true);
  await current.initWithPass("password");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("coverage", () => {
  const range = (start: number, end: number) => ({ start: new Date(start), end: new Date(end) });
  it("joins what touches and finds the gaps", () => {
    const covered = [range(10, 19), range(40, 50), range(20, 30)].reduce(addRange, [] as any);
    expect(covered).toEqual([{ start: 10, end: 30 }, { start: 40, end: 50 }]);
    expect(findMissing(covered, range(0, 60))).toEqual([range(0, 9), range(31, 39), range(51, 60)]);
    expect(findMissing(covered, range(12, 30))).toEqual([]);
  });
});

describe("financial month of a date", () => {
  it("is the same as the one of the screens", () => {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    for (const day of [1, 10, 28]) for (const mode of ["start", "next"] as const) {
      const expected = new FinancialMonthPeriod(day, mode);
      for (let i = 0; i < 800; i++) {
        const date = new Date(2025, 0, 1, i * 13);
        expect(toFinancialMonth(date, { day, mode, timeZone })).toBe(expected.getMonthForDate(date).key);
      }
    }
  });
  it("uses the time zone of the person", () => {
    const date = new Date("2026-06-01T01:00:00Z");
    expect(toFinancialMonth(date, { day: 1, mode: "start", timeZone: "America/Sao_Paulo" })).toBe("2026-05");
    expect(toFinancialMonth(date, { day: 1, mode: "start", timeZone: "UTC" })).toBe("2026-06");
  });
});

describe("loading by period", () => {
  beforeEach(async () => {
    await put("may", "2026-05-31");
    await put("june-1", "2026-06-01");
    await put("june-2", "2026-06-30");
    await put("july", "2026-07-01");
  });

  it("reads only the period, once", async () => {
    const repo = await open();
    await expect(repo.loadPeriod(month("2026-06"))).resolves.toEqual({ complete: true, confirmed: true, missing: [] });
    expect(ids(repo.getCache())).toEqual(["june-1", "june-2"]);
    // Before it, from when to ask for changes: one question for each way the date is stored
    expect(fake.serverReads).toEqual([0, 1, 2]);
    fake.serverReads = [];

    const next = await open();
    const onLocal = vi.fn(() => { expect(ids(next.getCache())).toEqual(["june-1", "june-2"]); });
    await expect(next.loadPeriod(month("2026-06"), { onLocal })).resolves.toMatchObject({ complete: true });
    expect(onLocal).toHaveBeenCalled();
    // Only the recent changes, none
    expect(fake.serverReads).toEqual([0]);
  });

  it("finds encrypted, legacy and plain dates", async () => {
    fake.remoteSet(path("legacy"), await legacy.encrypt(content("2026-06-15")));
    fake.remoteSet(path("legacy-may"), await legacy.encrypt(content("2026-05-15")));
    fake.remoteSet(path("plain"), content("2026-06-16"));
    fake.remoteSet(path("plain-may"), content("2026-05-16"));
    const repo = await open();
    await repo.loadPeriod(month("2026-06"));
    expect(ids(repo.getCache())).toEqual(["june-1", "june-2", "legacy", "plain"]);
    expect(repo.getLocalById("plain")!.date).toEqual(new Date("2026-06-16T12:00:00"));
  });

  it("brings recent changes of any period, also to months already read", async () => {
    await (await open()).loadPeriod(month("2026-06"));
    await put("june-1", "2026-06-01", { value: 9, _updatedAt: NOW });
    const repo = await open();
    repo.hold(month("2026-06"));
    await repo.loadPeriod(month("2026-06"));
    await flush();
    expect(repo.getLocalById("june-1")!.value).toBe(9);
  });

  it("brings them at each call when no screen is listening", async () => {
    const repo = await open();
    repo.hold(month("2026-06"));
    await repo.loadPeriod(month("2026-06"));
    await put("other-device", "2026-06-10", { _updatedAt: NOW });
    await repo.loadPeriod(month("2026-06"));
    expect(ids(repo.getCache())).toEqual(["june-1", "june-2", "other-device"]);
  });

  it("tells offline what is missing", async () => {
    await (await open()).loadPeriod(month("2026-06"));
    setOnline(false);
    const repo = await open();
    await expect(repo.loadPeriod(month("2026-06"))).resolves.toEqual({ complete: true, confirmed: false, missing: [] });
    const both = { start: month("2026-05").start, end: month("2026-06").end };
    await expect(repo.loadPeriod(both)).resolves.toEqual({
      complete: false, confirmed: false, missing: [{ start: month("2026-05").start, end: month("2026-05").end }],
    });
  });

  it("records nothing about a period that arrives after the account was left", async () => {
    const repo = await open();
    const getDocs = fake.api.getDocs;
    fake.api.getDocs = async (ref) => {
      const result = await getDocs(ref);
      repo.close();
      localStorage.clear();
      return result;
    };
    await repo.loadPeriod(month("2020-01"));
    await repo.getAll().catch(() => {});
    expect(Object.keys(localStorage)).toEqual([]);
  });

  it("downloads again when the browser erased the Firestore cache", async () => {
    await (await open()).loadPeriod(month("2026-06"));
    fake.local.clear();
    await newSession();
    const repo = await open();
    await repo.loadPeriod(month("2026-06"));
    expect(ids(repo.getCache())).toEqual(["june-1", "june-2"]);
  });

  it("keeps in memory only the periods in use", async () => {
    const repo = await open();
    const releaseMay = repo.hold(month("2026-05"));
    const releaseJune = repo.hold(month("2026-06"));
    await repo.loadPeriod(month("2026-05"));
    await repo.loadPeriod(month("2026-06"));
    releaseMay();
    expect(ids(repo.getCache())).toEqual(["june-1", "june-2"]);
    releaseJune();
    expect(repo.getCache()).toEqual([]);
  });

  it("does not lose what is being read when another screen releases the same period", async () => {
    const repo = await open();
    await repo.loadPeriod(month("2026-06"));
    const release = repo.hold(month("2026-06"));
    await repo.loadPeriod(month("2026-06"));
    repo.hold(month("2026-05"));
    // Holds only a part, so the release takes the rest out while it is being decrypted
    const waiting: (() => void)[] = [];
    const decrypt = current.decrypt.bind(current);
    vi.spyOn(current, "decrypt").mockImplementation(async (data: any) => {
      await new Promise<void>((resolve) => waiting.push(resolve));
      return decrypt(data);
    });
    const loading = repo.loadPeriod(month("2026-06"));
    await vi.waitFor(() => expect(waiting.length).toBeGreaterThan(0));
    release();
    repo.hold(month("2026-06"));
    vi.mocked(current.decrypt).mockImplementation(decrypt as any);
    waiting.forEach((resolve) => resolve());
    await loading;
    expect(ids(repo.getCache())).toEqual(["june-1", "june-2"]);
  });

  it("still keeps everything for the screens that wait for the whole collection", async () => {
    const repo = await open();
    await repo.waitUntilReady();
    repo.hold(month("2026-06"))();
    expect(repo.getCache()).toHaveLength(4);
    // From here on nothing is missing on this device
    fake.serverReads = [];
    const next = await open();
    await next.waitUntilReady();
    expect(next.getCache()).toHaveLength(4);
    expect(fake.serverReads).toEqual([0]);
  });

  it("does not follow the whole collection", async () => {
    const repo = await open();
    repo.addUpdatedEventListenner(() => {});
    await flush();
    fake.push();
    await flush();
    expect(repo.getCache(true)).toEqual([]);
  });

  it("finds an entry of any period by id", async () => {
    const repo = await open();
    expect((await repo.loadById("may"))!.id).toBe("may");
    expect(await repo.loadById("none")).toBeUndefined();
    await put("may", "2026-05-31", { value: 9, _updatedAt: new Date(NOW.getTime() + 60_000) });
    expect((await repo.loadById("may"))!.value).toBe(9);
    setOnline(false);
    await expect((await open()).loadById("july")).rejects.toThrow("not on this device");
  });

  it("finds the other side of a transfer on another day", async () => {
    await put("out", "2026-03-10", { transfer: { transferId: "t" } });
    await put("in", "2026-03-12", { transfer: { transferId: "t" } });
    const repo = await open();
    expect(ids(await repo.loadTransferLegs((await repo.loadById("out"))!))).toEqual(["in", "out"]);
  });

  it("reads the entries of an invoice month", async () => {
    const card = (year: number, invoice: number) => ({ cardId: "c", year, month: invoice, _updatedAt: OLD });
    const at = (id: string) => `Users/u/CreditCardRegistries/${id}`;
    fake.remoteSet(at("a"), await current.encrypt(card(2026, 6)));
    fake.remoteSet(at("b"), await legacy.encrypt(card(2026, 6)));
    fake.remoteSet(at("c"), card(2026, 6));
    fake.remoteSet(at("d"), await current.encrypt(card(2026, 7)));
    const repo = new CreditCardsRegistryRepository(new BalanceCacheRepository("u", current));
    repo.config(current);
    await repo.reset("u");
    const { items, ...result } = await repo.loadInvoiceMonth(2026, 6);
    expect(result).toEqual({ complete: true, confirmed: true, missing: [] });
    // A screen that releases its period takes them out of the memory, not out of the result
    repo.hold(month("2026-06"))();
    expect(repo.getCache()).toEqual([]);
    expect(ids(items)).toEqual(["a", "b", "c"]);
    fake.serverReads = [];
    await repo.loadInvoiceMonth(2026, 6);
    // One under an older key was just stored again
    expect(fake.serverReads).toEqual([1]);
  });
});

it("does not read an import again, not even a batch with a single time", async () => {
  // As the server does: one time for the whole batch, with more digits than a Date
  const time = new Timestamp(Math.floor(NOW.getTime() / 1000), 123_456_000);
  for (let i = 0; i < 400; i++) await put(`e${i}`, "2026-07-10");
  for (const [key, data] of fake.server) fake.remoteSet(key, { ...data, _updatedAt: time });
  const reads: number[] = [];
  for (const seconds of [10, 20, 60, 600, 3600]) {
    vi.setSystemTime(NOW.getTime() + seconds * 1000);
    fake.stopListeners();
    fake.serverReads = [];
    fake.listenerReads = 0;
    const repo = await open();
    repo.addUpdatedEventListenner(() => {});
    await repo.loadPeriod(month("2026-07"));
    await flush();
    fake.push();
    reads.push(fake.serverReads.reduce((sum, count) => sum + count, 0) + fake.listenerReads);
  }
  // The first is the download, and one to know from when to ask for changes
  expect(reads).toEqual([401, 0, 0, 0, 0]);
});

it("finds what another device sent before a write made here", async () => {
  await put("july", "2026-07-10");
  const start = async (minutes: number) => { vi.setSystemTime(NOW.getTime() + minutes * 60_000); return open(); };
  await (await start(0)).loadPeriod(month("2026-07"));
  const repo = await start(10);
  await repo.loadPeriod(month("2026-07"));
  // Nothing here follows the entries, as in the Home
  await put("theirs", "2026-07-11", { _updatedAt: Timestamp.fromMillis(NOW.getTime() + 11 * 60_000) });
  vi.setSystemTime(NOW.getTime() + 12 * 60_000);
  await repo.saveAll([new AccountsRegistry("", 0, "a", 5, "mine", new Date("2026-07-12T12:00:00"), true)]);
  const next = await start(20);
  next.hold(month("2026-07"));
  await next.loadPeriod(month("2026-07"));
  expect(next.getCache()).toHaveLength(3);
});

it("reads again a month covered while empty, when the browser erased the cache", async () => {
  await (await open()).loadPeriod(month("2026-07"));
  fake.local.clear();
  await put("later", "2026-07-10");
  // Changes brought at the start are older than the cursor of this device
  vi.setSystemTime(NOW.getTime() + 60_000);
  await newSession();
  const repo = await open();
  repo.hold(month("2026-07"));
  await expect(repo.loadPeriod(month("2026-07"))).resolves.toMatchObject({ complete: true });
  expect(ids(repo.getCache())).toEqual(["later"]);
});

it("keeps what it read of an empty collection when the app is opened again", async () => {
  // The document of the person, which is in the cache since the first access
  fake.local.set("Users/u", {});
  await (await open()).loadPeriod(month("2026-07"));
  await newSession();
  setOnline(false);
  await expect((await open()).loadPeriod(month("2026-07"))).resolves.toEqual({ complete: true, confirmed: false, missing: [] });
});

it("goes on answering after another device deleted everything while this one was listening", async () => {
  await put("july", "2026-07-10");
  const repo = await open();
  repo.hold(month("2026-07"));
  repo.addUpdatedEventListenner(() => {});
  await flush();
  fake.push();
  await repo.loadPeriod(month("2026-07"));
  vi.setSystemTime(NOW.getTime() + 60_000);
  fake.remoteDelete(path("july"));
  fake.remoteSet(path("_wiped"), await current.encrypt({ _deletedAt: new Date(), _updatedAt: Timestamp.now() }));
  fake.push();
  await flush();
  await repo.loadPeriod(month("2026-07"));
  // What was read again has to be noted as read, or totals and balances stay unavailable
  await expect(repo.loadPeriod(month("2026-07"), { localOnly: true })).resolves.toMatchObject({ complete: true });
});

it("reads the months again after another device deleted everything", async () => {
  await put("june", "2026-06-10");
  await put("july", "2026-07-10");
  const repo = await open();
  for (const key of ["2026-06", "2026-07"]) await repo.loadPeriod(month(key));
  vi.setSystemTime(NOW.getTime() + 86_400_000);
  for (const id of ["june", "july"]) fake.remoteDelete(path(id));
  fake.remoteSet(path("_wiped"), await current.encrypt({ _deletedAt: new Date(), _updatedAt: Timestamp.now() }));
  await put("new", "2026-07-11", { _updatedAt: Timestamp.now() });
  vi.setSystemTime(Date.now() + 60_000);
  const next = await open();
  next.hold(month("2026-06"));
  next.hold(month("2026-07"));
  for (const key of ["2026-07", "2026-06"]) {
    await expect(next.loadPeriod(month(key))).resolves.toMatchObject({ complete: true, confirmed: true });
  }
  expect(ids(next.getCache())).toEqual(["new"]);
});

it("gets the time of the server when it is sent, days after it was made offline", async () => {
  await put("july", "2026-07-10");
  const repo = await open();
  await repo.loadPeriod(month("2026-07"));
  setOnline(false);
  await repo.saveAll([new AccountsRegistry("", 0, "a", 5, "offline", new Date("2026-07-12T12:00:00"), true)]);
  const [id] = [...fake.local.keys()].filter((key) => key !== path("july"));
  // While it waits there is no time, and the entry can be read
  expect((await repo.getChangesSince(NOW)).items.map((item) => item._updatedAt instanceof Date)).toEqual([true]);
  vi.setSystemTime(NOW.getTime() + 3 * 86_400_000);
  setOnline(true);
  expect(fake.server.get(id)!._updatedAt.toDate().getTime()).toBe(Date.now());
});

it("reads a period once for whoever asks at the same time, and again after a change", async () => {
  await put("july", "2026-07-10");
  await (await open()).loadPeriod(month("2026-07"));
  const repo = await open();
  await repo.loadPeriod(month("2026-07"));
  const local = vi.spyOn(fake.api, "getDocsFromCache");
  await repo.loadPeriod(month("2026-07"));
  const alone = local.mock.calls.length;
  local.mockClear();
  const onLocal = vi.fn();
  const results = await Promise.all(Array.from({ length: 14 }, () => repo.loadPeriod(month("2026-07"), { onLocal })));
  expect(local).toHaveBeenCalledTimes(alone);
  expect(onLocal).toHaveBeenCalledTimes(14);
  expect(new Set(results.map(({ complete }) => complete))).toEqual(new Set([true]));

  const before = repo.loadPeriod(month("2026-07"));
  const [created] = await Promise.all([repo.saveAll([new AccountsRegistry("", 0, "a", 5, "new", new Date("2026-07-11T12:00:00"), true)]), before]);
  expect(created).toBe("synced");
  local.mockClear();
  await repo.loadPeriod(month("2026-07"));
  expect(local).toHaveBeenCalled();
  expect(repo.getCache(true)).toHaveLength(2);
});

it("does not give an answer from before a change to who asks after it", async () => {
  await put("july", "2026-07-10", { year: 2026, month: 7 });
  await (await open()).loadInvoiceMonth(2026, 7);
  const repo = await open();
  const read = fake.api.getDocsFromCache;
  let release = () => {};
  fake.api.getDocsFromCache = async (ref) => {
    const old = await read(ref);
    await new Promise<void>((resolve) => { release = resolve; });
    return old;
  };
  const before = repo.loadInvoiceMonth(2026, 7, { localOnly: true });
  await flush();
  fake.api.getDocsFromCache = read;
  await repo.delete("july");
  await expect(repo.loadInvoiceMonth(2026, 7, { localOnly: true })).resolves.toMatchObject({ items: [] });
  release();
  expect((await before).items).toHaveLength(1);
});

it("visits a period without reading the rest of the device", async () => {
  await put("june", "2026-06-10");
  await put("july", "2026-07-10");
  await (await open()).walk({}, () => {});
  const local = vi.spyOn(fake.api, "getDocsFromCache");
  const { visited, result } = await walked(await open(), "walkLocal", { range: month("2026-07") });
  expect(visited).toEqual(["july"]);
  expect(result.complete).toBe(true);
  const sizes = await Promise.all(local.mock.results.map(async ({ value }) => (await value).docs.length));
  expect(Math.max(...sizes)).toBe(1);
});

describe("showing what is on the device before the server answers", () => {
  const JULY = month("2026-07");

  it("says whether the device had the whole period, without asking the server", async () => {
    await put("june", "2026-06-10");
    await put("july", "2026-07-10");
    await (await open()).loadPeriod(JULY);
    fake.serverReads = [];
    const repo = await open();
    await expect(repo.loadPeriod(JULY, { localOnly: true })).resolves.toEqual({ complete: true, confirmed: false, missing: [] });
    expect(ids(repo.getCache(true))).toEqual(["july"]);
    const june = await repo.loadPeriod(month("2026-06"), { localOnly: true });
    expect(june).toMatchObject({ complete: false, confirmed: false });
    expect(june.missing).toHaveLength(1);
    await expect(repo.loadInvoiceMonth(2026, 7, { localOnly: true })).resolves.toEqual({ items: [], complete: false, confirmed: false, missing: [] });
    expect(fake.serverReads).toEqual([]);
  });

  it("does not confirm without an answer of the server", async () => {
    await put("july", "2026-07-10");
    await (await open()).loadPeriod(JULY);
    const answer = fake.api.getDocs;
    fake.api.getDocs = async () => { throw new Error("unavailable"); };
    await expect((await open()).loadPeriod(JULY)).resolves.toMatchObject({ complete: true, confirmed: false });
    await expect((await open()).loadInvoiceMonth(2026, 7)).resolves.toMatchObject({ complete: false, confirmed: false });
    fake.api.getDocs = answer;
    setOnline(false);
    expect(await (await open()).loadPeriod(JULY)).toEqual({ complete: true, confirmed: false, missing: [] });
  });
});

describe("opening the app again with a long history", () => {
  it("does not read or follow the whole collection", async () => {
    for (let i = 0; i < 1000; i++) await put(`e${i}`, new Date(2026, 6, 19 - i).toISOString().slice(0, 10));
    await (await open()).walk({}, () => {});
    await put("today", "2026-07-20", { _updatedAt: NOW });
    fake.serverReads = [];
    fake.wholeReads = [];
    fake.listenerReads = 0;

    const repo = await open();
    repo.addUpdatedEventListenner(() => {});
    repo.hold(month("2026-07"));
    await repo.loadPeriod(month("2026-07"));
    fake.push();
    await flush();

    expect(repo.getCache()).toHaveLength(20);
    expect(fake.wholeReads).toEqual([]);
    expect(fake.serverReads.reduce((a, b) => a + b, 0) + fake.listenerReads).toBeLessThan(5);
  });
});

describe("opening the app again after an import", () => {
  it("does not read the imported entries again", async () => {
    for (let i = 0; i < 300; i++) await put(`e${i}`, new Date(2026, 6, 19 - i).toISOString().slice(0, 10), { _updatedAt: NOW });
    vi.setSystemTime(NOW.getTime() + 10_000);
    const first = await open();
    await first.loadPeriod(month("2026-07"));
    await first.loadPeriod(month("2026-07"));
    expect(fake.serverReads.reduce((a, b) => a + b, 0)).toBeLessThan(30);
    for (const hours of [2, 4, 30]) {
      vi.setSystemTime(new Date(NOW.getTime() + hours * 3_600_000));
      fake.serverReads = [];
      await (await open()).loadPeriod(month("2026-07"));
    }
    expect(fake.serverReads).toEqual([0]);
  });

  it("does not bring the periods this device did not ask for", async () => {
    for (let i = 0; i < 300; i++) await put(`e${i}`, new Date(2026, 6, 19 - i).toISOString().slice(0, 10), { _updatedAt: new Date(NOW.getTime() - 3 * 3_600_000) });
    await (await open()).loadPeriod(month("2026-07"));
    vi.setSystemTime(new Date(NOW.getTime() + 30 * 3_600_000));
    fake.serverReads = [];
    await (await open()).loadPeriod(month("2026-07"));
    expect(fake.serverReads).toEqual([0]);
  });
});

describe("walking the history", () => {
  beforeEach(async () => {
    await put("july", "2026-07-01");
    await put("may-2", "2026-05-20");
    await put("may-1", "2026-05-10");
    await put("deleted", "2026-05-11", { _deletedAt: OLD });
    // After a gap longer than a year
    await put("first", "2024-02-10");
    await put("undated", null);
  });
  const ALL = ["july", "may-2", "may-1", "first", "undated"];

  it("goes from the newest to the oldest, undated at the end, keeping nothing in memory", async () => {
    const repo = await open();
    const { result, visited } = await walked(repo, "walk");
    expect(visited).toEqual(ALL);
    expect(result).toEqual({ complete: true, confirmed: true, missing: [] });
    expect(repo.getCache(true)).toEqual([]);

    fake.serverReads = [];
    const again = await walked(await open());
    expect(again.visited).toEqual(ALL);
    expect(again.result).toMatchObject({ complete: true, missing: [] });
    expect(fake.serverReads).toEqual([]);
  });

  it("goes on from where it stopped without reading again", async () => {
    const repo = await open();
    const seen: string[] = [];
    const result = await repo.walk({}, (items) => { seen.push(...items.map(({ id }) => id)); return seen.includes("may-1") ? false : undefined; });
    expect(result.complete).toBe(false);
    expect(result.missing[0].end < month("2026-05").start).toBe(true);
    fake.serverReads = [];
    expect((await walked(await open(), "walk")).visited).toEqual(ALL);
    expect(fake.serverReads.reduce((a, b) => a + b)).toBeLessThan(15);
  });

  describe("when everything is needed", () => {
    it("downloads from the oldest month and visits from the newest entry", async () => {
      fake.remoteSet(path("legacy"), await legacy.encrypt(content("2023-11-05")));
      const downloaded: string[] = [];
      const getDocs = fake.api.getDocs;
      fake.api.getDocs = async (ref: any) => {
        const result = await getDocs(ref);
        if (ref.conditions.length === 1) result.docs.forEach(({ id }: any) => { if (!downloaded.includes(id)) downloaded.push(id); });
        return result;
      };
      const repo = await open();
      const { result, visited } = await walked(repo, "walk", { everything: true });
      expect(visited).toEqual(["july", "may-2", "may-1", "first", "legacy", "undated"]);
      expect(result).toEqual({ complete: true, confirmed: true, missing: [] });
      expect(downloaded.slice(0, 2)).toEqual(["legacy", "first"]);
      expect(downloaded.at(-1)).toBe("july");

      // Everything is here: nothing is asked again but the recent changes. The legacy one was just stored again
      fake.serverReads = [];
      const again = await walked(await open(), "walk");
      expect(again).toMatchObject({ visited, result: { complete: true, confirmed: true } });
      expect(fake.serverReads).toEqual([1]);
    });

    it("goes on from where it stopped", async () => {
      const getDocs = fake.api.getDocs;
      let calls = 0;
      fake.api.getDocs = async (ref: any) => { if (++calls === 8) throw new Error("closed"); return getDocs(ref); };
      await (await open()).walk({ everything: true }, () => {});
      fake.api.getDocs = getDocs;
      const { result, visited } = await walked(await open(), "walk", { everything: true });
      expect(result.complete).toBe(true);
      expect(visited).toEqual(ALL);
    });
  });

  it("can be aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect((await open()).walk({ signal: controller.signal }, () => {})).resolves.toMatchObject({ complete: false });
  });

  it("locally, tells what was never downloaded", async () => {
    const repo = await open();
    await repo.loadPeriod(month("2026-05"));
    const { result, visited } = await walked(repo);
    expect(visited).toEqual(expect.arrayContaining(["may-2", "may-1"]));
    expect(result.complete).toBe(false);
    expect(result.missing).toEqual([
      { start: ALL_TIME.start, end: month("2026-04").end }, { start: month("2026-06").start, end: ALL_TIME.end },
    ]);
    expect((await walked(repo, "walkLocal", { range: month("2026-05") })).result).toMatchObject({ complete: true });
  });

  it("tells what changed since a moment", async () => {
    const repo = await open();
    await repo.walk({}, () => {});
    await put("july", "2026-07-01", { _updatedAt: NOW });
    await put("may-1", "2026-05-10", { _updatedAt: NOW, _deletedAt: NOW });
    const { items, deletedIds } = await (await open()).getChangesSince(new Date(NOW.getTime() - 1000));
    expect(ids(items)).toEqual(["july"]);
    expect(deletedIds).toEqual(["may-1"]);
  });
});
