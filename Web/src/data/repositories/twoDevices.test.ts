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
import BalanceSnapshotsRepository from "./BalanceSnapshotsRepository";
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
/** Saved balances the app itself found to be wrong: reading the history again hides the mistake. */
let corrected = 0;

const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);
const newEntry = (accountId: string, value: number, date: Date) =>
  new AccountsRegistry("", RegistryType.ACCOUNT, accountId, value, "entry", date, true);

/** A device with the app open. Only one is used at a time, as there is one global Firestore. */
class Phone {
  readonly store: FakeDevice;
  entries!: AccountTransactionsRepository;
  balances?: BalanceSnapshotsRepository;
  service!: BalanceService;

  /** @param listens whether some screen follows the entries: the Home does not. */
  constructor(name: string, private server: Map<string, any>, private listens: boolean) {
    this.store = new FakeDevice(name, server);
  }

  use(): this {
    inUse = this;
    holder.fake = this.store;
    Object.defineProperty(navigator, "onLine", { value: this.store.online, configurable: true });
    return this;
  }

  async open(): Promise<this> {
    this.use();
    this.balances?.stop();
    this.store.close();
    writeLocalFinancialMonth({ day: 1, mode: "start", timeZone: deviceTimeZone() });
    const entries = new AccountTransactionsRepository();
    const invoices = new CreditCardInvoicesRepository();
    const balances = new BalanceSnapshotsRepository("u", encryptor);
    for (const repository of [entries, invoices]) {
      repository.config(encryptor);
      repository.setBalanceSnapshots(balances);
      await repository.reset("u");
      if (this.listens) repository.addUpdatedEventListenner(() => {});
    }
    balances.start();
    Object.assign(this, { entries, balances });
    this.service = new BalanceService(accounts, entries as any, invoices as any, balances as any, new FinancialMonthPeriod(1));
    return this.sync();
  }

  async sync(): Promise<this> {
    await this.use().store.sync();
    return this;
  }

  /** With a connection, a listener is told about a change right away. */
  async hear(): Promise<this> {
    return this.listens && this.store.online ? this.sync() : this.use();
  }

  disconnect(isNoticed: boolean) {
    this.store.disconnect(isNoticed);
    this.use();
  }

  async connect() {
    this.store.online = true;
    this.use().store.connect();
    await idle();
  }

  /** Cents by account, and saves what was missing. */
  async read(month = new Date().getMonth()) {
    this.use();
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
  vi.useFakeTimers({ toFake: ["Date"], now: START });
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
  it.each([
    [true, true], [true, false], [false, true], [false, false],
  ])("an offline edit over an entry the other one moved (listens: %s, noticed: %s)", async (listens, isNoticed) => {
    const [a, b] = await openPhones([listens, listens]);
    await a.use().entries.saveAll([newEntry("a", 100, new Date(2026, 2, 10, 12))]);
    const [{ id }] = (await a.sync()).entries.getCache().filter(({ value }) => value === 100).concat([{ id: "A-4" } as any]);
    await b.sync();
    // Opened again, so that it is not an entry created in this session
    await a.open();
    a.disconnect(isNoticed);

    advance(60_000);
    await b.use().entries.set({ id, date: new Date(2026, 0, 10, 12) }, true);
    await b.sync();
    await b.read();

    a.use();
    const mine = await a.entries.loadById(id);
    await a.entries.set(Object.assign(Object.create(Object.getPrototypeOf(mine)), mine, { value: 150 }));
    await expectSameBalances([a, b], "after reconnecting");
  }, 20_000);

  it.each(Array.from({ length: 24 }, (_, i) => 300 + i))("a random sequence of changes (%i)", async (seed) => {
    let state = seed * 7919 + 13;
    const next = () => (state = (state * 16807) % 2147483647) / 2147483647;
    const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
    const randomDate = () => new Date(2026, Math.floor(next() * 7), 1 + Math.floor(next() * 19), 12);
    let created = 0;
    const newValue = () => (++created * 101) / 100;
    const phones = await openPhones([next() < 0.5, next() < 0.5]);
    /** Known to be on the device when it goes offline, as it could not be changed otherwise. */
    const pickId = (phone: Phone) => pick([...phone.store.local.keys()].filter((path) => path.includes("/AccountsRegistries/")).sort()
      .concat("Users/u/AccountsRegistries/A-1")).split("/").pop()!;

    const steps = {
      create: async (phone: Phone) => { await phone.entries.saveAll([newEntry(pick(ACCOUNTS), newValue(), randomDate())]); },
      move: async (phone: Phone) => { await phone.entries.set({ id: pickId(phone), date: randomDate(), accountId: pick(ACCOUNTS) }, true); },
      read: async (phone: Phone) => { await phone.read(); },
      restart: async (phone: Phone) => { await phone.open(); },
      days: async () => { advance(DAY * (1 + Math.floor(next() * 12))); },
      /** One changes what the other has just moved, and whose balances are already saved. */
      race: async (phone: Phone) => {
        const other = phones[1 - phones.indexOf(phone)];
        const id = pickId(phone);
        await phone.sync();
        await other.sync();
        phone.use();
        const how = pick(["online", "offline", "not noticed"]);
        if (how !== "online") phone.disconnect(how === "offline");
        advance(60_000);
        await other.use().entries.set({ id, date: randomDate(), accountId: pick(ACCOUNTS) }, true);
        await other.sync();
        await other.read();
        advance(60_000);
        await phone.hear();
        if (next() < 0.2) await phone.entries.delete(id);
        else await phone.entries.set({ id, ...pick([{ value: newValue() }, { date: randomDate() }, { paid: false }]) }, true);
        await idle();
        if (how !== "online") await phone.connect();
        await phone.sync();
        await other.sync();
      },
    };
    const names = ["create", "race", "race", "race", "move", "read", "restart", "days"] as const;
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
