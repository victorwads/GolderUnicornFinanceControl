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
import BalanceSnapshotsRepository from "./BalanceSnapshotsRepository";
import CreditCardInvoicesRepository from "./CreditCardsInvoicesRepository";
import { deviceTimeZone, writeLocalFinancialMonth } from "./financialMonth";
import Encryptor from "../crypt/Encryptor";

const ACCEPTED = "guapp_balanceSnapshots.accepted.u";
const JANUARY = "2026-01";
const MAY = "2026-05";

let fake: FakeFirestore;
let encryptor: Encryptor;
let entries: AccountTransactionsRepository;
let invoices: CreditCardInvoicesRepository;
let balances: BalanceSnapshotsRepository;

const entry = (id: string, day: string, extra: object = {}): any =>
  ({ id, accountId: "a", date: new Date(`${day}T12:00:00`), value: 10, paid: true, description: id, ...extra });
const stored = (accountId = "a") => fake.server.get(`Users/u/BalanceSnapshots/${accountId}`);
const changes = (accountId = "a", config = "1start") => stored(accountId)?.changes?.[config];
const settle = async () => { fake.push(); await new Promise((resolve) => setTimeout(resolve, 5)); };
const open = async () => {
  await settle();
  return (await balances.open(["a"])).get("a")!;
};
const validMonths = async () => Object.keys((await open()).months).sort();
const saveBoth = async () => balances.save(await open(), { [JANUARY]: 1, [MAY]: 2 });

async function start() {
  balances?.stop();
  entries = new AccountTransactionsRepository();
  invoices = new CreditCardInvoicesRepository();
  balances = new BalanceSnapshotsRepository("u", encryptor);
  for (const repo of [entries, invoices]) {
    repo.config(encryptor);
    repo.setBalanceSnapshots(balances);
    await repo.reset("u");
    repo.addUpdatedEventListenner(() => {});
  }
  balances.start();
  await settle();
}

beforeEach(async () => {
  if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
  Object.defineProperty(navigator, "onLine", { value: true, configurable: true });
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-07-20T12:00:00") });
  localStorage.clear();
  fake = holder.fake = new FakeFirestore();
  encryptor = new Encryptor(1);
  await encryptor.initWithPass("password");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  await start();
});
afterEach(() => { balances.stop(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("monthly balances", () => {
  it("returns what was saved, encrypted on the server", async () => {
    await expect(saveBoth()).resolves.toBe(true);
    expect((await open()).months).toEqual({ [JANUARY]: 1, [MAY]: 2 });
    expect(Object.values(stored()!.balances as string[]).every((text) => text.startsWith("$O"))).toBe(true);
  });

  it("does not save the current month", async () => {
    await expect(balances.save(await open(), { "2026-07": 1 })).resolves.toBe(false);
  });

  it("drops only the balances from the month of the entry on", async () => {
    await saveBoth();
    await entries.saveAll([entry("june", "2026-06-01")]);
    expect(await validMonths()).toEqual([JANUARY, MAY]);
    await entries.saveAll([entry("march", "2026-03-10")]);
    expect(await validMonths()).toEqual([JANUARY]);
  });

  it("follows the financial month, not the calendar", async () => {
    writeLocalFinancialMonth({ day: 10, mode: "start", timeZone: deviceTimeZone() });
    await saveBoth();
    await entries.saveAll([entry("current", "2026-06-10")]);
    expect(await validMonths()).toEqual([JANUARY, MAY]);
    await entries.saveAll([entry("still-may", "2026-06-09")]);
    expect(await validMonths()).toEqual([JANUARY]);
    expect(changes("a", "10start")).toEqual({ "2026-06": 1, "2026-05": 1 });
  });

  it("counts the previous and the new month and account", async () => {
    await entries.saveAll([entry("x", "2026-03-10")]);
    await entries.set({ id: "x", date: new Date("2026-04-10T12:00:00"), accountId: "b" }, true);
    expect(changes("a")).toEqual({ "2026-03": 2 });
    expect(changes("b")).toEqual({ "2026-04": 1 });
    await entries.delete("x");
    await entries.restore(["x"]);
    expect(changes("b")).toEqual({ "2026-04": 3 });
    expect(entries.getCache()).toHaveLength(1);
  });

  it("finds the previous month of an entry that is not in memory", async () => {
    await entries.saveAll([entry("x", "2026-03-10")]);
    await start();
    expect(entries.getCache()).toEqual([]);
    await entries.set({ id: "x", date: new Date("2026-04-10T12:00:00") }, true);
    expect(changes()).toEqual({ "2026-03": 2, "2026-04": 1 });

    fake.local.clear();
    await start();
    await entries.delete("x");
    expect(changes()).toEqual({ "2026-03": 2, "2026-04": 2 });
  });

  it("is not touched by fields that do not change the balance", async () => {
    await entries.saveAll([entry("x", "2026-03-10")]);
    await settle();
    await entries.set({ id: "x", categoryId: "c" }, true);
    await entries.saveAll([entry("x", "2026-03-10", { tags: ["t"], description: "other" })]);
    expect(changes()).toEqual({ "2026-03": 1 });
    await entries.set({ id: "x", paid: false }, true);
    expect(changes()).toEqual({ "2026-03": 2 });
  });

  it("follows the payment and the value of an invoice", async () => {
    const invoice: any = { id: "i", cardId: "c", year: 2026, month: 3, value: 5, invoiceDate: new Date() };
    await invoices.saveAll([invoice]);
    expect(changes()).toBeUndefined();
    await invoices.set({ id: "i", paymentAccountId: "a", paymentDate: new Date("2026-03-15T12:00:00"), paidValue: 5 }, true);
    expect(changes()).toEqual({ "2026-03": 1 });
    await invoices.set({ id: "i", value: 6 }, true);
    expect(changes()).toEqual({ "2026-03": 2 });
    // From here on only what left the account counts, not the total
    await invoices.set({ id: "i", closed: true }, true);
    expect(changes()).toEqual({ "2026-03": 3 });
    await settle();
    await invoices.saveAll([{ ...invoice, value: 9, paidValue: 5, closed: true, paymentAccountId: "a", paymentDate: new Date("2026-03-15T12:00:00") }]);
    expect(changes()).toEqual({ "2026-03": 3 });
    await invoices.set({ id: "i", paidValue: 9 }, true);
    expect(changes()).toEqual({ "2026-03": 4 });
  });

  describe("changing an invoice", () => {
    const base: any = { id: "c_2026-03", cardId: "c", year: 2026, month: 3, value: 5, invoiceDate: new Date(2026, 2, 1) };
    const PATH = "Users/u/CreditCardInvoices/c_2026-03";
    const read = async () => encryptor.decrypt(fake.server.get(PATH)!);
    const pay = (invoice: any) => Object.assign(Object.create(Object.getPrototypeOf(invoice)), invoice, {
      paymentAccountId: "a", paymentDate: new Date("2026-04-05T12:00:00"), paidValue: invoice.value,
    });
    const goOffline = () => {
      fake.online = false;
      Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
    };

    it("creates, pays, moves and unpays, with the counters of before and after", async () => {
      await expect(invoices.changeInvoice(base.id, (current) => { expect(current).toBeUndefined(); return base; })).resolves.toBe("synced");
      expect(changes()).toBeUndefined();
      await invoices.changeInvoice(base.id, (current) => pay(current));
      expect(changes()).toEqual({ "2026-04": 1 });
      await invoices.changeInvoice(base.id, (current) => { current!.paymentAccountId = "b"; return Object.assign({}, current) as any; });
      expect(changes("a")).toEqual({ "2026-04": 2 });
      expect(changes("b")).toEqual({ "2026-04": 1 });
      await invoices.changeInvoice(base.id, (current) => Object.assign({}, current, { paymentAccountId: undefined, paymentDate: undefined, paidValue: undefined }) as any);
      expect(changes("b")).toEqual({ "2026-04": 2 });
      expect(await read()).not.toHaveProperty("paidValue");
      expect(await read()).toMatchObject({ cardId: "c", value: 5 });
      expect(invoices.getLocalById(base.id)!.paid).toBe(false);
    });

    it("discards the affected balances as soon as it resolves", async () => {
      await saveBoth();
      await settle();
      await invoices.changeInvoice(base.id, () => pay(base));
      // Without the listener having told anything yet
      expect((await balances.open(["a"])).get("a")!.months).toEqual({ [JANUARY]: 1 });
    });

    it("starts from the server and keeps the fields changed by another device", async () => {
      await invoices.saveAll([{ ...base }]);
      fake.remoteSet(PATH, await encryptor.encrypt({ ...pay(base), id: undefined, _updatedAt: new Date() }));
      await invoices.changeInvoice(base.id, (current) => Object.assign({}, current, { value: 8 }) as any);
      expect(await read()).toMatchObject({ value: 8, paymentAccountId: "a", paidValue: 5 });
      expect(changes()).toEqual({ "2026-04": 1 });
    });

    it("writes nothing when nothing changes or the function throws", async () => {
      await invoices.saveAll([{ ...base }]);
      const before = fake.server.get(PATH);
      await invoices.changeInvoice(base.id, (current) => current!);
      await expect(invoices.changeInvoice(base.id, () => { throw new Error("already paid"); })).rejects.toThrow("already paid");
      expect(fake.server.get(PATH)).toBe(before);
    });

    it("offline, uses the version of this device and discards every balance", async () => {
      await invoices.saveAll([{ ...base }]);
      goOffline();
      await expect(invoices.changeInvoice(base.id, (current) => Object.assign({}, current, { value: 8 }) as any)).resolves.toBe("pending");
      expect(invoices.getLocalById(base.id)!.value).toBe(8);
      fake.goOnline();
      expect(changes("_all")).toEqual({ "0000-00": 1 });
    });

    it("offline, creates one this device never saw without erasing it", async () => {
      goOffline();
      await expect(invoices.changeInvoice(base.id, () => ({ ...base }))).resolves.toBe("pending");
      fake.goOnline();
      expect(await read()).toMatchObject({ value: 5 });
      expect(changes("_all")).toEqual({ "0000-00": 1 });
    });
  });

  it("refuses a balance saved while an offline change was on its way", async () => {
    await saveBoth();
    fake.remoteSet("Users/u/BalanceSnapshots/a", { ...stored()!, changes: { "1start": { "2026-02": 1 } } });
    expect(await validMonths()).toEqual([JANUARY]);
  });

  it("refuses every balance after a change by a device with another financial month", async () => {
    await saveBoth();
    fake.remoteSet("Users/u/BalanceSnapshots/a", { ...stored()!, changes: { "15next": { "2026-06": 1 } } });
    expect(await validMonths()).toEqual([]);
  });

  it("starts again when the financial month changes, even if the cleaning is interrupted", async () => {
    await entries.saveAll([entry("x", "2025-12-10")]);
    await saveBoth();
    writeLocalFinancialMonth({ day: 15, mode: "start", timeZone: deviceTimeZone() });
    expect(await validMonths()).toEqual([]);
    await balances.clear();
    expect(stored()).toEqual({ changes: {}, cleared: 1 });
    await saveBoth();
    expect(await validMonths()).toEqual([JANUARY, MAY]);
  });

  it("is not used on a device in another time zone", async () => {
    await saveBoth();
    writeLocalFinancialMonth({ day: 1, mode: "start", timeZone: deviceTimeZone() === "Asia/Tokyo" ? "UTC" : "Asia/Tokyo" });
    expect(await open()).toMatchObject({ months: {}, canSave: false });
  });

  it("does not save what was computed before a change", async () => {
    const opened = await open();
    await entries.saveAll([entry("x", "2026-03-10")]);
    await settle();
    await expect(balances.save(opened, { [MAY]: 2 })).resolves.toBe(false);
    await expect(balances.save(opened, { [JANUARY]: 1 })).resolves.toBe(true);
  });

  it("offline, returns what is valid counting the changes not sent yet", async () => {
    await saveBoth();
    await settle();
    fake.online = false;
    Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
    await entries.saveAll([{ ...entry("", "2026-03-10"), id: entries.newId() }]);
    expect(await open()).toMatchObject({ months: { [JANUARY]: 1 }, canSave: false });
  });

  it("discards everything when an offline change may be over a version it does not know", async () => {
    await entries.saveAll([entry("x", "2026-03-10", { value: 100 })]);
    await settle();
    // Another device, seen by no one here
    fake.online = false;
    Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
    await settle();
    const moved = await encryptor.encrypt({ ...entry("x", "2026-01-10", { value: 100 }), id: undefined, _updatedAt: new Date() });
    fake.remoteSet("Users/u/AccountsRegistries/x", moved);
    await entries.set({ id: "x", value: 150 }, true);
    // Created here and not sent yet: no other device can have changed it
    const id = entries.newId();
    await entries.saveAll([{ ...entry("", "2026-06-10"), id }]);
    await entries.set({ id, value: 11 }, true);
    fake.goOnline();
    expect(changes("_all")).toEqual({ "0000-00": 1 });
    expect(changes()).toMatchObject({ "2026-06": 2 });
  });

  it("does not trust the listener right after the connection was lost", async () => {
    await entries.saveAll([entry("x", "2026-03-10")]);
    await settle();
    // The listener was not told yet
    fake.online = false;
    Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
    await entries.set({ id: "x", value: 150 }, true);
    fake.goOnline();
    expect(changes("_all")).toEqual({ "0000-00": 1 });
  });

  it("discards everything when the server does not answer to a change over a known version", async () => {
    await entries.saveAll([entry("x", "2026-03-10")]);
    await settle();
    // The browser still says it is connected
    fake.online = false;
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: new Date("2026-07-20T12:00:00") });
    /** Encryption takes real time, so the wait of the write starts at an unknown moment. */
    const pass = async <T,>(write: Promise<T>): Promise<T> => {
      let isDone = false;
      void write.finally(() => { isDone = true; });
      while (!isDone) {
        await new Promise((resolve) => setImmediate(resolve));
        await vi.advanceTimersByTimeAsync(500);
      }
      return write;
    };
    const created = entries.saveAll([{ ...entry("", "2026-06-10"), id: entries.newId() }]);
    await expect(pass(created)).resolves.toBe("pending");
    expect(fake.local.get("Users/u/BalanceSnapshots/_all")).toBeUndefined();
    await pass(entries.set({ id: "x", value: 150 }, true));
    fake.goOnline();
    expect(changes("_all")).toEqual({ "0000-00": 1 });
  });

  it("asks the server for the previous version when no screen is listening", async () => {
    await entries.saveAll([entry("x", "2026-03-10")]);
    const { server, local } = fake;
    await start();
    Object.assign(fake, { server, local });
    const quiet = new AccountTransactionsRepository();
    quiet.config(encryptor);
    quiet.setBalanceSnapshots(balances);
    await quiet.reset("u");
    fake.remoteSet("Users/u/AccountsRegistries/x", await encryptor.encrypt({ ...entry("x", "2026-01-10"), _updatedAt: new Date() }));
    await quiet.set({ id: "x", value: 150 }, true);
    expect(changes("_all")).toBeUndefined();
    expect(changes()).toMatchObject({ "2026-01": 1 });
  });

  it("reads the month again when another device changed it, not for a change made here", async () => {
    const july = { start: new Date(2026, 6, 1), end: new Date(new Date(2026, 7, 1).getTime() - 1) };
    entries.hold(july);
    await entries.saveAll([{ ...entry("", "2026-07-02"), id: entries.newId() }]);
    await settle();
    await entries.loadPeriod(july);
    await entries.saveAll([{ ...entry("", "2026-07-03"), id: entries.newId() }]);
    await settle();
    await new Promise((resolve) => setTimeout(resolve, 120));
    fake.serverReads = [];
    await entries.loadPeriod(july);
    expect(fake.serverReads).toEqual([]);

    // Made long ago on a device that was offline: no recent date tells it
    fake.remoteSet("Users/u/AccountsRegistries/late", await encryptor.encrypt({ ...entry("late", "2026-07-04"), _updatedAt: new Date(2026, 5, 1) }));
    const { "2026-07": count } = changes();
    fake.remoteSet("Users/u/BalanceSnapshots/a", { ...stored()!, changes: { "1start": { ...changes(), "2026-07": count + 1 } } });
    await settle();
    await entries.loadPeriod(july);
    expect(entries.getCache()).toHaveLength(3);
  });

  it.each([true, false])("refuses the affected balances before the listener tells the counters (online: %s)", async (isOnline) => {
    await entries.saveAll([entry("x", "2026-03-10")]);
    await saveBoth();
    await settle();
    fake.online = isOnline;
    Object.defineProperty(navigator, "onLine", { value: isOnline, configurable: true });
    await entries.saveAll([{ ...entry("", "2026-04-10"), id: entries.newId() }]);
    expect((await balances.open(["a"])).get("a")!.months).toEqual({ [JANUARY]: 1 });
    if (!isOnline) return;
    fake.writeError = new Error("unavailable");
    await expect(entries.saveAll([{ ...entry("", "2026-01-10"), id: entries.newId() }])).rejects.toThrow();
    expect((await balances.open(["a"])).get("a")!.months).toEqual({ [JANUARY]: 1 });
  });

  it("does not write what was still being saved when the account was left", async () => {
    const opened = await open();
    let release = () => {};
    const encrypt = encryptor.encrypt.bind(encryptor);
    vi.spyOn(encryptor, "encrypt").mockImplementationOnce(async (data: any) => {
      await new Promise<void>((resolve) => { release = resolve; });
      return encrypt(data);
    });
    const saving = balances.save(opened, { [MAY]: 2 });
    await vi.waitFor(() => expect(encryptor.encrypt).toHaveBeenCalled());
    // Another person signs in, on another server as far as this test goes
    balances.stop();
    const next = holder.fake = new FakeFirestore();
    release();
    await expect(saving).resolves.toBe(false);
    expect([...next.server.keys(), ...next.local.keys(), ...fake.server.keys()]).toEqual([]);
  });

  it("does not write over a change made while it was being saved", async () => {
    const opened = await open();
    const encrypt = encryptor.encrypt.bind(encryptor);
    vi.spyOn(encryptor, "encrypt").mockImplementationOnce(async (data: any) => {
      await entries.saveAll([{ ...entry("", "2026-03-10"), id: entries.newId() }]);
      await settle();
      return encrypt(data);
    });
    await expect(balances.save(opened, { [MAY]: 2, [JANUARY]: 1 })).resolves.toBe(true);
    expect(await validMonths()).toEqual([JANUARY]);
    expect(Object.keys(stored()!.balances)).toEqual([JANUARY]);
  });

  it("does not go back to older counters when a read ends after the listener", async () => {
    await saveBoth();
    await settle();
    const before = fake.server.get("Users/u/BalanceSnapshots/a")!;
    let release = () => {};
    const getDoc = fake.api.getDoc;
    fake.api.getDoc = async (ref) => {
      const old = await getDoc(ref);
      await new Promise<void>((resolve) => { release = resolve; });
      return old;
    };
    const refreshing = balances.refresh(new Set(["a/2026-03"]));
    await vi.waitFor(() => expect(release).not.toBeUndefined());
    await new Promise((resolve) => setTimeout(resolve, 5));
    // Another device changes March meanwhile, and the listener tells it first
    fake.remoteSet("Users/u/BalanceSnapshots/a", { ...before, changes: { "1start": { "2026-03": 1 } } });
    await settle();
    release();
    await refreshing;
    expect(Object.keys((await balances.open(["a"])).get("a")!.months)).toEqual([JANUARY]);
  });

  it("does not return a balance erased while it was being decrypted", async () => {
    await saveBoth();
    await settle();
    const decrypt = encryptor.decryptText.bind(encryptor);
    vi.spyOn(encryptor, "decryptText").mockImplementationOnce(async (text) => {
      // Everything is deleted, and the counters with it
      fake.remoteDelete("Users/u/BalanceSnapshots/a");
      await settle();
      return decrypt(text);
    });
    expect((await balances.open(["a"])).get("a")!.months).toEqual({});
  });

  it("does not write the opening of an account that was left meanwhile", async () => {
    const encrypt = encryptor.encrypt.bind(encryptor);
    vi.spyOn(encryptor, "encrypt").mockImplementationOnce(async (data: any) => {
      balances.stop();
      return encrypt(data);
    });
    await balances.saveOpening("a");
    expect(fake.server.has("Users/u/BalanceSnapshots/a")).toBe(false);
  });

  it("does not come back when a calculation goes on after the account was left", async () => {
    await saveBoth();
    await settle();
    const listeners = vi.spyOn(fake.api, "onSnapshot");
    balances.stop();
    const opened = (await balances.open(["a"])).get("a")!;
    await settle();
    expect(opened.canSave).toBe(false);
    await expect(balances.save(opened, { "2026-02": 5 })).resolves.toBe(false);
    balances.start();
    expect(listeners).not.toHaveBeenCalled();
    expect(Object.keys(stored()!.balances)).toEqual([JANUARY, MAY]);

    // The next sign-in has its own
    await start();
    expect(await validMonths()).toEqual([JANUARY, MAY]);
    await expect(balances.save(await open(), { "2026-02": 5 })).resolves.toBe(true);
  });

  it("listens again after a failure that is not a refusal", async () => {
    const listen = fake.api.onSnapshot;
    let fail: (error: Error) => void = () => {};
    fake.api.onSnapshot = ((ref: any, options: any, next: any, onError: any) => {
      if (ref.path.endsWith("/BalanceSnapshots")) fail = onError;
      return listen(ref, options, next);
    }) as any;
    await start();
    fail(new Error("unavailable"));
    const opening = balances.open(["a"]);
    await settle();
    expect((await opening).get("a")!.canSave).toBe(true);
  });

  it("returns the revision of when it was opened", async () => {
    const opened = await open();
    expect(opened.getRevision(MAY)).toBe(balances.getRevision("a", MAY));
    const [january, may] = [opened.getRevision(JANUARY), opened.getRevision(MAY)];
    await entries.saveAll([{ ...entry("", "2026-03-10"), id: entries.newId() }]);
    await settle();
    expect(opened.getRevision(MAY)).toBe(may);
    expect(balances.getRevision("a", MAY)).not.toBe(may);
    expect(balances.getRevision("a", JANUARY)).toBe(january);
  });

  it("stops following its changes when the account is left", async () => {
    const listener = vi.fn();
    balances.addCountListener(listener);
    // The listener never tells the new counters, so it would wait for them
    await entries.saveAll([{ ...entry("", "2026-07-02"), id: entries.newId() }]);
    const read = vi.spyOn(balances, "getChangeCount");
    balances.stop();
    await new Promise((resolve) => setTimeout(resolve, 120));
    read.mockClear();
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(read).not.toHaveBeenCalled();
    expect(listener).not.toHaveBeenCalled();
  });

  it("identifies the entries a balance comes from, before and after each batch", async () => {
    const seen = new Set<string>();
    const january = balances.getRevision("a", "2026-01");
    const april = balances.getRevision("a", "2026-04");
    const commit = vi.fn();
    balances.addBalanceChangeListener(() => { commit(entries.getCache().length); seen.add(balances.getRevision("a", "2026-04")); });
    await entries.saveAll(Array.from({ length: 900 }, () => ({ ...entry("", "2026-03-10"), id: entries.newId() })));
    expect(balances.getRevision("a", "2026-01")).toBe(january);
    expect(seen.has(april)).toBe(false);
    // Each of the three batches is told again when its entries can be read
    expect(commit.mock.calls.map(([count]) => count)).toEqual([0, 399, 399, 798, 798, 900]);

    const before = balances.getRevision("a", "2026-04");
    fake.writeError = new Error("permission-denied");
    await expect(entries.saveAll([entry("y", "2026-03-10")])).rejects.toThrow();
    expect(balances.getRevision("a", "2026-04")).not.toBe(before);
  });

  it("tells which months changed, here and on other devices", async () => {
    const listener = vi.fn();
    balances.addBalanceChangeListener(listener);
    await entries.saveAll([{ ...entry("", "2026-03-10"), id: entries.newId() }]);
    expect(listener).toHaveBeenLastCalledWith([{ accountId: "a", month: "2026-03" }]);
    await settle();
    listener.mockClear();
    const now = new Date();
    fake.remoteSet("Users/u/AccountsRegistries/remote", await encryptor.encrypt({ ...entry("remote", "2026-02-10"), _createdAt: now, _updatedAt: now }));
    await settle();
    await vi.waitFor(() => expect(listener).toHaveBeenCalledWith([{ accountId: "a", month: "2026-02" }]));
    fake.remoteSet("Users/u/AccountsRegistries/old", await encryptor.encrypt({ ...entry("old", "2026-02-10"), _createdAt: new Date(2020, 1), _updatedAt: now }));
    await settle();
    await vi.waitFor(() => expect(listener).toHaveBeenLastCalledWith(null));
  });

  it("discards everything when the previous version cannot be known", async () => {
    await saveBoth();
    fake.online = false;
    Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
    await expect(entries.set({ id: "never-seen", value: 3 }, true)).rejects.toThrow("not on this device");
    await entries.saveAll([entry("never-seen", "2026-06-10")]);
    fake.goOnline();
    expect(changes("_all")).toEqual({ "0000-00": 1 });
  });

  it("keeps the batches within the limit, counting the accounts", async () => {
    fake.batches = [];
    await entries.saveAll(Array.from({ length: 300 }, (_, i) =>
      ({ ...entry("", "2026-03-10", { accountId: `acc${i}` }), id: entries.newId() })));
    expect(fake.batches).toEqual([400, 200]);
  });

  it("writes both sides of a transfer in the same batch, with their counters", async () => {
    const others = Array.from({ length: 398 }, (_, i) => ({ ...entry("", "2026-03-10"), id: "", description: String(i) }));
    const side = (accountId: string, value: number) => ({ ...entry("", "2026-03-10"), id: "", accountId, value, transfer: { transferId: "t" } });
    fake.batches = [];
    await entries.saveAll([...others, side("a", -5), side("b", 5)]);
    expect(fake.batches).toEqual([399, 4]);
  });

  it("saves the entry without counters until the server accepts the collection", async () => {
    localStorage.removeItem(ACCEPTED);
    await entries.saveAll([entry("x", "2026-03-10")]);
    expect(fake.server.has("Users/u/AccountsRegistries/x")).toBe(true);
    expect(changes()).toBeUndefined();
    // Accepted later: what was not counted discards every balance
    await settle();
    expect(changes("_all")).toEqual({ "0000-00": 1 });
  });

  it("starts a new account from zero, until it has an old entry", async () => {
    await balances.saveOpening("a");
    expect((await open()).months).toEqual({ "2026-06": 0 });
    await entries.saveAll([entry("x", "2026-03-10")]);
    expect((await open()).months).toEqual({});
  });

  it("refuses what was being calculated while everything was deleted", async () => {
    // A history from before the counters: nothing tells that it was deleted
    const old = await encryptor.encrypt({ ...entry("old", "2026-03-10"), id: undefined, _updatedAt: new Date(2020, 1) });
    fake.remoteSet("Users/u/AccountsRegistries/old", old);
    const opened = await open();
    expect(opened.canSave).toBe(true);
    await entries.waitUntilReady();
    fake.remoteDelete("Users/u/AccountsRegistries/old");
    await balances.deleteAll();
    // Before and after the listener tells it, here or on another device
    await balances.save(opened, { [MAY]: 10_000 });
    expect(await validMonths()).toEqual([]);
    await balances.save(opened, { [MAY]: 10_000 });
    expect(await validMonths()).toEqual([]);
    await saveBoth();
    expect(await validMonths()).toEqual([JANUARY, MAY]);
  });

  it("is deleted with the entries", async () => {
    await entries.saveAll([entry("x", "2026-03-10")]);
    await saveBoth();
    await entries.deleteAll();
    await invoices.deleteAll();
    expect([...fake.server]).toEqual([["Users/u/BalanceSnapshots/_all", { cleared: 2 }]]);
  });
});
