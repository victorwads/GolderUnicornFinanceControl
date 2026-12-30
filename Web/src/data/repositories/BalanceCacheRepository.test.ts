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

import AccountTransactionsRepository from "./AccountTransactionsRepository";
import { checkLocalCache, endSession } from "./userDocument";
import BalanceCacheRepository from "./BalanceCacheRepository";
import CreditCardInvoicesRepository from "./CreditCardsInvoicesRepository";
import { deviceTimeZone, writeLocalFinancialMonth } from "./financialMonth";
import Encryptor from "../crypt/Encryptor";

const MONTHS = ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07"];
const BALANCES = Object.fromEntries(MONTHS.map((month, index) => [month, index + 1]));

let fake: FakeFirestore;
let encryptor: Encryptor;
let entries: AccountTransactionsRepository;
let invoices: CreditCardInvoicesRepository;
let balances: BalanceCacheRepository;

/** A new one. With an id of its own it is taken as one made here, as newId() would tell. */
const entry = (id: string, day: string, extra: object = {}): any => {
  if (id) (entries as any).createdIds.add(id);
  return { id: id || entries.newId(), accountId: "a", date: new Date(`${day}T12:00:00`), value: 10, paid: true, description: id, ...extra };
};
const stored = (accountId = "a") => Object.keys(fake.server.get(`Users/u/BalanceCache/${accountId}`)?.balances ?? {}).sort();
const settle = async () => { fake.push(); await new Promise((resolve) => setTimeout(resolve, 5)); };
const saved = async (accountId = "a", options?: { localOnly?: boolean }) => {
  await settle();
  return (await balances.open([accountId], options)).months.get(accountId)!;
};
const save = (months: Record<string, number> = BALANCES, revision = balances.getRevision()) => balances.save(new Map([["a", months], ["b", months]]), revision);
const setOnline = (isOnline: boolean) => {
  fake.online = isOnline;
  Object.defineProperty(navigator, "onLine", { value: isOnline, configurable: true });
};

async function start() {
  balances?.stop();
  balances = new BalanceCacheRepository("u", encryptor);
  entries = new AccountTransactionsRepository(balances);
  invoices = new CreditCardInvoicesRepository(balances);
  for (const repo of [entries, invoices]) {
    repo.config(encryptor);
    await repo.reset("u");
  }
  balances.start();
  if (fake.online) await settle();
}

beforeEach(async () => {
  if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-07-20T12:00:00") });
  localStorage.clear();
  fake = holder.fake = new FakeFirestore();
  setOnline(true);
  encryptor = new Encryptor(1);
  await encryptor.initWithPass("password");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  await start();
  await expect(save()).resolves.toBe(true);
  await settle();
});
afterEach(() => { balances.stop(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("cache of the balances", () => {
  it("returns what was saved, encrypted on the server, with the date of the calculation", async () => {
    expect(await saved()).toEqual(BALANCES);
    const texts = Object.values(fake.server.get("Users/u/BalanceCache/a")!.balances as string[]);
    expect(texts.every((text) => text.startsWith("$O"))).toBe(true);
    const { calculatedAt, ...older } = JSON.parse((await encryptor.decryptText(texts[0]))!);
    expect(calculatedAt).toBe(new Date().toISOString());
    // It decides nothing: one without it is as good
    const { text } = await encryptor.encrypt({ text: JSON.stringify(older) });
    fake.remoteSet("Users/u/BalanceCache/a", { balances: { "2026-01": text } });
    await settle();
    expect(await saved()).toEqual({ "2026-01": 1 });
  });

  it("does not use what comes after a missing month", async () => {
    const { balances: texts } = fake.server.get("Users/u/BalanceCache/a")!;
    fake.remoteSet("Users/u/BalanceCache/a", { balances: Object.fromEntries(Object.entries(texts).filter(([month]) => month !== "2026-04")) });
    await settle();
    expect(Object.keys(await saved())).toEqual(["2026-01", "2026-02", "2026-03"]);
  });

  it("erases in the write of the entry the balances from its month on", async () => {
    await entries.saveAll([entry("x", "2026-06-10")]);
    expect(stored()).toEqual(MONTHS.slice(0, 5));
    expect(stored("b")).toEqual(MONTHS);
    // Moved to an older month of another account: both of them
    await entries.set({ id: "x", date: new Date("2026-03-10T12:00:00"), accountId: "b" }, true);
    expect(stored("b")).toEqual(MONTHS.slice(0, 2));
    expect(await saved()).toEqual(Object.fromEntries(Object.entries(BALANCES).slice(0, 5)));
  });

  it("erases when an entry is deleted and restored, but not for what does not change a balance", async () => {
    await entries.saveAll([entry("x", "2026-07-10")]);
    await settle();
    await save();
    await entries.set({ id: "x", description: "other", tags: ["t"] }, true);
    expect(stored()).toEqual(MONTHS);
    await entries.delete("x");
    expect(stored()).toEqual(MONTHS.slice(0, 6));
    await settle();
    await save();
    await entries.restore(["x"]);
    expect(stored()).toEqual(MONTHS.slice(0, 6));
  });

  it("follows the financial month, not the calendar", async () => {
    writeLocalFinancialMonth({ day: 15, mode: "start", timeZone: deviceTimeZone() });
    // Those had other limits
    expect(await saved()).toEqual({});
    await save();
    await entries.saveAll([entry("x", "2026-07-14")]);
    expect(stored()).toEqual(MONTHS.slice(0, 5));
  });

  it("follows the payment of an invoice", async () => {
    const invoice: any = { id: invoices.newId(), cardId: "c", year: 2026, month: 3, value: 5, invoiceDate: new Date() };
    await invoices.saveAll([invoice]);
    expect(stored()).toEqual(MONTHS);
    await invoices.set({ id: invoice.id, paymentAccountId: "a", paymentDate: new Date("2026-04-15T12:00:00"), paidValue: 5 }, true);
    expect(stored()).toEqual(MONTHS.slice(0, 3));
  });

  it("keeps the balances of before the oldest month of an import, without the whole history here", async () => {
    // As an import writes: many new entries, with ids of the repository
    const imported = ["2026-07-05", "2026-06-20", "2026-07-30"].map((day) => ({ ...entry("", day), id: entries.newId() }));
    await entries.saveAll(imported);
    expect(stored()).toEqual(MONTHS.slice(0, 5));
    expect(stored("b")).toEqual(MONTHS);
  });

  it("erases everything for a change of an entry that is not on this device", async () => {
    await entries.set({ id: "unknown", value: 20 }, true);
    await settle();
    expect(stored()).toEqual([]);
    expect(stored("b")).toEqual([]);
  });

  it("erases everything when the cache was erased and a change comes before any read", async () => {
    await entries.saveAll([entry("x", "2026-06-10")]);
    await entries.getAll();
    await settle();
    await save();
    fake.local.clear();
    endSession();
    await checkLocalCache("u");
    await start();
    await entries.delete("x");
    await settle();
    expect(stored()).toEqual([]);
    expect(stored("b")).toEqual([]);
  });

  it("erases everything for an entry without a usable date or too old", async () => {
    await entries.saveAll([entry("x", "1999-01-10")]);
    expect(stored()).toEqual([]);
    await settle();
    await save();
    await entries.saveAll([{ ...entry("y", "2026-01-10"), date: undefined }]);
    expect(stored()).toEqual([]);
  });

  it("does not save what started to be summed before a change, even one made while it was encrypted", async () => {
    const revision = balances.getRevision();
    await entries.saveAll([entry("x", "2026-07-10")]);
    await settle();
    await expect(save(BALANCES, revision)).resolves.toBe(false);
    expect(stored()).toEqual(MONTHS.slice(0, 6));

    const encrypt = encryptor.encrypt.bind(encryptor);
    let isFirst = true;
    vi.spyOn(encryptor, "encrypt").mockImplementation(async (data: any) => {
      if (isFirst) {
        isFirst = false;
        await entries.saveAll([entry("y", "2026-06-10")]);
      }
      return encrypt(data);
    });
    await expect(save()).resolves.toBe(false);
    expect(stored()).toEqual(MONTHS.slice(0, 5));
  });

  it("offline, uses what is on the device without the months changed here, and saves nothing", async () => {
    setOnline(false);
    await entries.saveAll([entry("", "2026-06-10")]);
    expect(Object.keys(await saved())).toEqual(MONTHS.slice(0, 5));
    expect((await balances.open(["a"])).canSave).toBe(false);
    await expect(save()).resolves.toBe(false);
    setOnline(true);
    fake.goOnline();
    expect(stored()).toEqual(MONTHS.slice(0, 5));
  });

  it("after days closed, shows what is on the device and saves only over what the server has now", async () => {
    const { balances: texts } = fake.server.get("Users/u/BalanceCache/a")!;
    fake.stopListeners();
    fake.server.set("Users/u/BalanceCache/a", { balances: { "2026-01": texts["2026-01"] } });
    balances.stop();
    balances = new BalanceCacheRepository("u", encryptor);
    expect(await saved("a", { localOnly: true })).toEqual(BALANCES);
    expect((await balances.open(["a"], { localOnly: true })).canSave).toBe(false);
    await expect(save()).resolves.toBe(false);

    const told = vi.fn();
    balances.addUpdatedEventListenner(told);
    const opening = balances.open(["a"]);
    await settle();
    expect(await opening).toEqual({ months: new Map([["a", { "2026-01": 1 }]]), canSave: true });
    expect(told).toHaveBeenCalled();
  });

  it("does not save when the server does not answer", async () => {
    balances.stop();
    balances = new BalanceCacheRepository("u", encryptor);
    const opening = balances.open(["a"]);
    vi.setSystemTime(Date.now() + 60_000);
    expect(await opening).toEqual({ months: new Map([["a", BALANCES]]), canSave: false });
  });

  it("is not used on a device in another time zone", async () => {
    writeLocalFinancialMonth({ day: 1, mode: "start", timeZone: deviceTimeZone() === "Asia/Tokyo" ? "UTC" : "Asia/Tokyo" });
    expect(await balances.open(["a"])).toEqual({ months: new Map([["a", {}]]), canSave: false });
  });

  it("writes nothing after the account was left, and does not listen again", async () => {
    let release = () => {};
    const encrypt = encryptor.encrypt.bind(encryptor);
    vi.spyOn(encryptor, "encrypt").mockImplementation(async (data: any) => {
      await new Promise<void>((resolve) => { release = resolve; });
      return encrypt(data);
    });
    const saving = balances.save(new Map([["a", { "2026-01": 9 }]]), balances.getRevision());
    await vi.waitFor(() => expect(encryptor.encrypt).toHaveBeenCalled());
    // Another person signs in, on another server as far as this test goes
    balances.stop();
    const next = holder.fake = new FakeFirestore();
    release();
    await expect(saving).resolves.toBe(false);
    const opening = balances.saveOpening("new");
    release();
    await opening;
    await balances.open(["a"]);
    expect([...next.server.keys(), ...next.local.keys()]).toEqual([]);
  });

  it("starts a new account from zero", async () => {
    await balances.saveOpening("new");
    await settle();
    expect(await saved("new")).toEqual({ "2026-06": 0 });
  });

  it("is deleted with the entries, and refuses what was being summed", async () => {
    const revision = balances.getRevision();
    await balances.deleteAll();
    expect([...fake.server.keys()].filter((path) => path.includes("BalanceCache"))).toEqual([]);
    await settle();
    await expect(save(BALANCES, revision)).resolves.toBe(false);
  });
});
