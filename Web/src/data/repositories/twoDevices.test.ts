import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { webcrypto } from "crypto";
import { FakeDevice } from "./testing/fakeDevice";

const holder = vi.hoisted(() => ({ fake: null as any }));
vi.mock("firebase/firestore", async (original) => {
  const names = ["getFirestore", "collection", "doc", "where", "or", "and", "query", "limit", "orderBy", "getDocs", "getDocsFromCache",
    "getDoc", "getDocFromCache", "getCountFromServer", "setDoc", "deleteDoc", "writeBatch", "onSnapshot", "runTransaction"];
  return {
    ...(await original<object>()),
    ...Object.fromEntries(names.map((name) => [name, (...args: any[]) => holder.fake.api[name](...args)])),
  };
});
vi.mock("./ResourcesUseRepositoryShared", () => ({ addResourceUse: vi.fn() }));
vi.mock(".", () => ({ default: () => ({}) }));

import { AccountsRegistry, RegistryType } from "@models";
import Encryptor from "../crypt/Encryptor";
import { BalanceService } from "../service/BalanceService";
import FinancialMonthPeriod from "../utils/FinancialMonthPeriod";
import AccountTransactionsRepository from "./AccountTransactionsRepository";
import BalanceCacheRepository from "./BalanceCacheRepository";
import CreditCardInvoicesRepository from "./CreditCardsInvoicesRepository";
import { deviceTimeZone, writeLocalFinancialMonth } from "./financialMonth";

const START = new Date("2026-07-20T12:00:00").getTime();
const DAY = 24 * 60 * 60 * 1000;
const ACCOUNTS = ["a", "b", "c"];
const accounts: any = {
  getCache: () => ACCOUNTS.map((id) => ({ id, initialBalance: 0 })),
  getLocalById: (id: string) => ({ id, initialBalance: 0 }),
  addUpdatedEventListenner: () => () => {},
};
const idle = (ms = 6) => new Promise((resolve) => setTimeout(resolve, ms));

let encryptor: Encryptor;
let inUse: Phone;
/**
 * There is one localStorage for both phones, the one of the phone in use. So what a phone still does on
 * its own has to end before the other one is used.
 */
const repositories = new Set<any>();
const working = new Set<Promise<unknown>>();
async function quiet() {
  await idle();
  for (const repository of repositories) await repository.decoding;
  while (working.size > 0) await Promise.all(working);
}
function track(repository: any) {
  repositories.add(repository);
  const advance = repository.advanceCursor.bind(repository);
  repository.advanceCursor = (docs: unknown) => {
    const done = advance(docs).finally(() => working.delete(done));
    working.add(done);
    return done;
  };
}
/** Saved balances the app itself found to be wrong: reading the history again hides the mistake. */
let corrected = 0;

/** The real time. Each phone shows its own. */
let now = START;
const advance = (ms: number) => {
  now += ms;
  vi.setSystemTime(now + (inUse?.clock ?? 0));
};
const newEntry = (accountId: string, value: number, date: Date) =>
  new AccountsRegistry("", RegistryType.ACCOUNT, accountId, value, "entry", date, true);

/** A device with the app open. Only one is used at a time, as there is one global Firestore. */
class Phone {
  readonly store: FakeDevice;
  entries!: AccountTransactionsRepository;
  balances?: BalanceCacheRepository;
  service!: BalanceService;
  /** How much its clock is ahead, or behind when negative. */
  clock = 0;

  /** @param listens whether some screen follows the entries: the Home does not. */
  constructor(name: string, private server: Map<string, any>, private listens: boolean) {
    this.store = new FakeDevice(name, server);
    this.store.serverTime = () => now;
  }

  use(): this {
    inUse = this;
    advance(0);
    holder.fake = this.store;
    Object.defineProperty(navigator, "onLine", { value: this.store.online, configurable: true });
    return this;
  }

  async open(): Promise<this> {
    await quiet();
    this.use();
    this.balances?.stop();
    this.store.close();
    writeLocalFinancialMonth({ day: 1, mode: "start", timeZone: deviceTimeZone() });
    const entries = new AccountTransactionsRepository();
    const invoices = new CreditCardInvoicesRepository();
    const balances = new BalanceCacheRepository("u", encryptor);
    for (const repository of [entries, invoices]) {
      track(repository);
      repository.config(encryptor);
      repository.setBalanceCache(balances);
      await repository.reset("u");
      if (this.listens) repository.addUpdatedEventListenner(() => {});
    }
    balances.start();
    Object.assign(this, { entries, balances });
    this.service = new BalanceService(accounts, entries as any, invoices as any, balances as any, new FinancialMonthPeriod(1));
    return this.sync();
  }

  async sync(): Promise<this> {
    await quiet();
    await this.use().store.sync();
    await quiet();
    return this;
  }

  /** With a connection, a listener is told about a change right away: the one of the balances is always on. */
  async hear(): Promise<this> {
    await quiet();
    return this.store.online ? this.sync() : this.use();
  }

  disconnect(isNoticed: boolean) {
    this.store.disconnect(isNoticed);
    this.use();
  }

  async connect() {
    await quiet();
    this.store.online = true;
    this.use().store.connect();
    await idle();
  }

  /** Cents by account, and saves what was missing. */
  async read(month = new Date().getMonth()) {
    await this.hear();
    const { accounts: found, complete } = await this.service.load(ACCOUNTS, new Date(2026, month, 15));
    await idle();
    await this.sync();
    return { complete, cents: ACCOUNTS.map((id) => Math.round(found.get(id)! * 100)) };
  }

  /** What the server has, added one by one. */
  async sum(month = new Date().getMonth()) {
    const cents = Object.fromEntries(ACCOUNTS.map((id) => [id, 0]));
    for (const [path, data] of this.server) {
      if (!path.includes("/AccountsRegistries/")) continue;
      const entry: any = await encryptor.decrypt(data);
      if (entry.paid && !entry._deletedAt && entry.date < new Date(2026, month + 1, 1)) cents[entry.accountId] += Math.round(entry.value * 100);
    }
    return { complete: true, cents: Object.values(cents) };
  }
}

async function openPhones(listens: [boolean, boolean]) {
  const server = new Map<string, any>();
  const phones = [new Phone("A", server, listens[0]), new Phone("B", server, listens[1])] as const;
  for (const phone of phones) await phone.open();
  // Every account has something old, so a wrong opening is not corrected by reading everything
  await phones[0].use().entries.saveAll(ACCOUNTS.map((id) => newEntry(id, 10, new Date(2025, 10, 5, 12))));
  for (const phone of phones) { await phone.sync(); await phone.read(); }
  corrected = 0;
  return phones;
}

async function expectSameBalances(phones: readonly Phone[], when: string) {
  for (const phone of phones) if (!phone.store.online) await phone.connect();
  for (let i = 0; i < 2; i++) for (const phone of phones) { advance(1000); await phone.sync(); }
  for (const phone of phones) {
    for (const month of [0, 1, 4, 5, new Date().getMonth()]) {
      expect(await phone.read(month), `${when}, ${phone.store.name}, month ${month + 1}`).toEqual(await phone.sum(month));
    }
  }
  expect(corrected, when).toBe(0);
}

beforeEach(async () => {
  if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => inUse.store.storage.get(key) ?? null,
    setItem: (key: string, value: string) => { inUse.store.storage.set(key, String(value)); },
    removeItem: (key: string) => { inUse.store.storage.delete(key); },
  });
  now = START;
  repositories.clear();
  working.clear();
  vi.useFakeTimers({ toFake: ["Date"], now });
  encryptor = new Encryptor(1);
  await encryptor.initWithPass("password");
  vi.spyOn(console, "warn").mockImplementation((message) => { if (String(message).startsWith("Saved balances differed")) corrected++; });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  inUse.balances?.stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("balances with two devices", () => {
  // The time of a change is the one of the server, whatever the clock of the device
  it.each([[-45 * 60_000, "behind"], [2 * 60 * 60_000, "ahead"]])("a change right after an import, by a phone whose clock is %i ms off (%s)", async (clock) => {
    const [a, b] = await openPhones([true, true]);
    const imported = Array.from({ length: 80 }, (_, i) => newEntry("a", 1 + i, new Date(2026, 5, 10, 12)));
    await a.use().entries.saveAll(imported);
    const { id } = imported[40];
    await a.sync();
    await b.sync();
    b.clock = clock;
    for (let i = 0; i < 2; i++) { advance(5_000); await a.open(); }

    advance(5_000);
    const entry = (await b.use().entries.loadById(id))!;
    await b.entries.saveAll([Object.assign(entry, { date: new Date(2026, 3, 10, 12) })]);
    await b.sync();
    await b.read(4);
    advance(5_000);
    await (await a.hear()).entries.loadById(id);
    await a.entries.set({ id, value: 200 }, true);
    await expectSameBalances([a, b], "after both changes");
  }, 20_000);

  it.each(Array.from({ length: 30 }, (_, i) => 300 + i))("a random sequence of changes (%i)", async (seed) => {
    let state = seed * 7919 + 13;
    const next = () => (state = (state * 16807) % 2147483647) / 2147483647;
    const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
    const randomDate = () => new Date(2026, Math.floor(next() * 7), 1 + Math.floor(next() * 19), 12);
    let created = 0;
    const newValue = () => (++created * 101) / 100;
    const phones = await openPhones([next() < 0.5, next() < 0.5]);
    const pickId = (phone: Phone) => pick([...phone.store.local.keys()].filter((path) => path.includes("/AccountsRegistries/")).sort()
      .concat("Users/u/AccountsRegistries/A-1")).split("/").pop()!;

    const steps = {
      create: async (phone: Phone) => { await phone.entries.saveAll([newEntry(pick(ACCOUNTS), newValue(), randomDate())]); },
      move: async (phone: Phone) => { 
        const id = pickId(phone);
        // As a form does, whatever this device knew about it
        await phone.entries.loadById(id);
        await phone.entries.set({ id, ...pick([{ date: randomDate(), accountId: pick(ACCOUNTS) }, { value: newValue() }, { paid: false }]) }, true);
      },
      remove: async (phone: Phone) => { await phone.entries.delete(pickId(phone)); },
      read: async (phone: Phone) => { await phone.read(); },
      restart: async (phone: Phone) => { await phone.open(); },
      /** Many at once, followed by reloads. */
      import: async (phone: Phone) => {
        if (phone.store.local.size > 250) return;
        const date = randomDate();
        await phone.entries.saveAll(Array.from({ length: 60 }, () => newEntry(pick(ACCOUNTS), newValue(), date)));
        for (let i = 0; i < 2; i++) { advance(10_000); await phone.open(); }
      },
      days: async () => { advance(DAY * (1 + Math.floor(next() * 12))); },
      /** Works without a connection while the other one goes on. */
      offline: async (phone: Phone) => {
        const other = phones[1 - phones.indexOf(phone)];
        phone.disconnect(next() < 0.5);
        await steps.create(phone);
        advance(DAY);
        await steps.create(await other.hear());
        if (next() < 0.5) await steps.import(other.use());
        await other.read(pick([1, 3, 4, 5]));
        await quiet();
        await steps.create(phone.use());
        await phone.connect();
      },
    };
    phones[1].clock = pick([0, -20 * 60_000, -45 * 60_000, 2 * 60 * 60_000]);
    const names = ["create", "offline", "offline", "move", "move", "remove", "read", "restart", "import", "days"] as const;
    const log: string[] = [];
    for (let step = 1; step <= 20; step++) {
      advance(60_000);
      const phone = await pick(phones).hear();
      const name = pick(names);
      log.push(`${phone.store.name}:${name}`);
      await steps[name](phone);
      if (next() < 0.5) await phone.sync();
      if (step % 10 === 0) await expectSameBalances(phones, log.join(" "));
    }
  }, 60_000);
});
