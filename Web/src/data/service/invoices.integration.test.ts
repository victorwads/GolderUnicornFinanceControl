import { webcrypto } from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeFirestore } from '../repositories/testing/fakeFirestore';

const holder = vi.hoisted(() => ({ fake: null as any }));
vi.mock('firebase/firestore', async (original) => {
  const names = ['getFirestore', 'collection', 'doc', 'where', 'or', 'and', 'limit', 'query', 'getDocs', 'getDocsFromCache', 'getDoc',
    'getDocFromCache', 'getCountFromServer', 'setDoc', 'deleteDoc', 'writeBatch', 'onSnapshot', 'runTransaction', 'orderBy'];
  return {
    ...(await original<object>()),
    ...Object.fromEntries(names.map((name) => [name, (...args: any[]) => holder.fake.api[name](...args)])),
  };
});
vi.mock('../repositories/ResourcesUseRepositoryShared', async (original) => ({ ...(await original<object>()), addResourceUse: vi.fn() }));

import { CreditCard, CreditCardInvoice, CreditCardRegistry, RegistryType } from '@models';
import getRepositories, { clearRepositories, resetRepositories, waitUntilReady } from '@repositories';
import { clearServices, getServices, resetServices } from '.';
import Encryptor from '../crypt/Encryptor';

const NOW = new Date(2026, 6, 20, 12);
const OLD = new Date(2020, 0, 1);
const JULY_2025 = { year: 2025, month: 7 };
const AUGUST_2025 = { year: 2025, month: 8 };
const PAYMENT = { accountId: 'a', date: new Date(2025, 6, 10), amount: 500 };

/** Real repositories and services over a simulated Firestore. */
describe('invoices and account balances', () => {
  let fake: FakeFirestore;
  let encryptor: Encryptor;
  let hash: Awaited<ReturnType<typeof Encryptor.createHash>>;
  let push: ReturnType<typeof setInterval>;
  /** Balances are saved in the background, after they are given. */
  let saves: Promise<unknown>[];

  const put = async (path: string, data: object) => fake.remoteSet(`Users/u/${path}`, await encryptor.encrypt({ _updatedAt: OLD, ...data }));
  /** The same data on a device with nothing saved. */
  async function openDevice() {
    await Promise.all(saves);
    clearServices();
    clearRepositories();
    localStorage.clear();
    const { server } = fake;
    fake = holder.fake = new FakeFirestore();
    fake.server = server;
    resetServices('u', await resetRepositories('u', hash));
    const store = getRepositories().balanceCache;
    const save = store.save.bind(store);
    store.save = (...args) => {
      const saving = save(...args);
      saves.push(saving.catch(() => undefined));
      return saving;
    };
    await waitUntilReady('accounts', 'creditCards');
  }

  beforeEach(async () => {
    if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    ['log', 'warn', 'error'].forEach((level) => vi.spyOn(console, level as 'log').mockImplementation(() => undefined));
    saves = [];
    fake = holder.fake = new FakeFirestore();
    hash = await Encryptor.createHash('password');
    encryptor = new Encryptor(1);
    await encryptor.initWithHash(hash);
    for (const id of ['a', 'b']) {
      await put(`Accounts/${id}`, { name: id, initialBalance: 1000, includeInTotal: true, archived: false, bankId: '' });
      await put(`AccountsRegistries/${id}`, { type: RegistryType.ACCOUNT, accountId: id, value: 10.1, description: '', date: new Date(2025, 4, 5), paid: true, tags: [] });
    }
    await put('CreditCards/c', { name: 'C', brand: 'Visa', accountId: 'a', closingDay: 1, dueDay: 10 });
    push = setInterval(() => fake.push(), 5);
    await openDevice();
  });
  afterEach(async () => {
    await Promise.all(saves);
    clearInterval(push);
    clearServices();
    clearRepositories();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const summary = async (month = JULY_2025) => {
    const { complete, get } = await getServices().invoices.loadMonth(month);
    expect(complete).toBe(true);
    return get('c');
  };
  /** Reads the balances and checks them against every document on the server. */
  async function balances(date = NOW) {
    const { accounts, complete } = await getServices().balance.load(['a', 'b'], date);
    expect(complete).toBe(true);
    await Promise.all(saves);
    const { end } = getServices().timeline.period.getPeriodForDate(date);
    const direct: Record<string, number> = { a: 1000, b: 1000 };
    for (const [path, data] of fake.server) {
      const [, , collection] = path.split('/');
      if (collection !== 'AccountsRegistries' && collection !== 'CreditCardInvoices') continue;
      const item = await encryptor.decrypt(data) as any;
      if (item._deletedAt) continue;
      if (collection === 'AccountsRegistries' && item.paid && item.date <= end) direct[item.accountId] += item.value;
      if (collection === 'CreditCardInvoices' && item.paidValue !== undefined && item.paymentDate <= end) {
        direct[item.paymentAccountId] -= item.closed === undefined ? item.value : item.paidValue;
      }
    }
    for (const id of ['a', 'b']) expect(accounts.get(id)).toBeCloseTo(direct[id], 3);
    return [accounts.get('a'), accounts.get('b')];
  }
  const savedBalances = () => JSON.stringify([...fake.server]
    .filter(([path]) => path.includes('/BalanceCache/') && !path.includes('/card_')).sort());
  const purchase = (value: number, month = JULY_2025, installment?: CreditCardRegistry['installment']) => new CreditCardRegistry(
    getRepositories().creditCardsTransactions.newId(), 'c', month.month, month.year, new Date(2025, 5, 20), 'x', value,
    [], undefined, undefined, undefined, installment
  );

  it('a payment without any purchase stays the same when they are added a year later', async () => {
    const { invoices } = getServices();
    await invoices.close('c', JULY_2025, 500, PAYMENT);
    expect(await balances()).toEqual([510.1, 1010.1]);
    expect(await summary()).toMatchObject({ state: 'paid', total: 500, paidAmount: 500, entriesTotal: 0, difference: 500 });
    const saved = savedBalances();
    expect(saved).toContain('2025-07');

    const { creditCardsTransactions: entries } = getRepositories();
    const steps: [() => Promise<unknown>, number][] = [
      [() => entries.set(first), 300],
      [() => entries.saveAll([purchase(250), purchase(50.5)]), -0.5],
      [() => entries.set({ id: first.id, value: 20 } as any, true), 179.5],
      [() => invoices.moveEntries([first], 1, false), 199.5],
      [() => entries.delete(first.id), 199.5],
      [() => entries.set(purchase(-10)), 209.5],
    ];
    const first = purchase(200);
    for (const [step, difference] of steps) {
      await step();
      expect(await summary()).toMatchObject({ state: 'paid', total: 500, paidAmount: 500, difference });
      expect(await balances()).toEqual([510.1, 1010.1]);
      expect(savedBalances()).toBe(saved);
      expect((await summary(AUGUST_2025)).carriedOver).toBe(0);
    }
  }, 30_000);

  it('only the payment itself moves the account, and the rest goes to the next invoice', async () => {
    const { invoices } = getServices();
    const check = async (expected: number[], carriedOver: number) => {
      expect(await balances()).toEqual(expected);
      expect((await summary(AUGUST_2025)).carriedOver).toBe(carriedOver);
    };
    await balances();
    await invoices.close('c', JULY_2025, 800);
    const untouched = savedBalances();
    await check([1010.1, 1010.1], 0);
    expect(savedBalances()).toBe(untouched);

    await invoices.pay('c', JULY_2025, PAYMENT);
    await check([510.1, 1010.1], 300);
    await invoices.pay('c', JULY_2025, PAYMENT);
    await check([510.1, 1010.1], 300);

    const paid = savedBalances();
    await invoices.close('c', JULY_2025, 700);
    await check([510.1, 1010.1], 200);
    await invoices.close('c', JULY_2025, 800);
    await check([510.1, 1010.1], 300);
    expect(savedBalances()).toBe(paid);

    await invoices.changePayment('c', JULY_2025, { ...PAYMENT, amount: 600 });
    await check([410.1, 1010.1], 200);
    await invoices.changePayment('c', JULY_2025, { ...PAYMENT, amount: 900 });
    await check([110.1, 1010.1], -100);
    await invoices.changePayment('c', JULY_2025, { accountId: 'b', date: new Date(2025, 8, 3), amount: 900 });
    await check([1010.1, 110.1], -100);
    expect(await balances(new Date(2025, 7, 20))).toEqual([1010.1, 1010.1]);
    await expect(invoices.reopen('c', JULY_2025)).rejects.toThrow();
    await invoices.undoPayment('c', JULY_2025);
    await check([1010.1, 1010.1], 0);
    await invoices.reopen('c', JULY_2025);
    await check([1010.1, 1010.1], 0);
    expect(await summary()).toMatchObject({ state: 'open', total: 0 });
  }, 30_000);

  it('does not change any balance of old data, nor what is saved, by opening it', async () => {
    await put('CreditCardInvoices/old', {
      cardId: 'c', invoiceDate: new Date(2025, 6, 1), ...JULY_2025, value: 800, paidValue: 500, paymentDate: PAYMENT.date, paymentAccountId: 'a',
    });
    await put('CreditCardInvoices/unpaid', { cardId: 'c', invoiceDate: new Date(2025, 5, 1), year: 2025, month: 6, value: 40 });
    const before = JSON.stringify([...fake.server].filter(([path]) => path.includes('/CreditCardInvoices/')));
    await openDevice();
    expect(await balances()).toEqual([210.1, 1010.1]);
    expect(await summary()).toMatchObject({ state: 'paid', total: 800, paidAmount: 800, carriedOver: 0 });
    expect(await summary({ year: 2025, month: 6 })).toMatchObject({ state: 'closed', total: 40 });
    expect((await summary(AUGUST_2025)).carriedOver).toBe(0);
    expect(JSON.stringify([...fake.server].filter(([path]) => path.includes('/CreditCardInvoices/')))).toBe(before);

    // Changing the total keeps the document and what already left the account
    await getServices().invoices.close('c', JULY_2025, 900);
    expect(await balances()).toEqual([210.1, 1010.1]);
    expect((await summary()).invoice?.id).toBe('old');
  }, 30_000);

  it('two devices that close the same invoice save only one', async () => {
    await getServices().invoices.close('c', JULY_2025, 800, PAYMENT);
    await openDevice();
    await getServices().invoices.close('c', JULY_2025, 750);
    expect([...fake.server.keys()].filter((path) => path.includes('/CreditCardInvoices/'))).toEqual(['Users/u/CreditCardInvoices/c_2025-07']);
    expect(await summary()).toMatchObject({ total: 750, paidAmount: 500, duplicates: [] });
    await expect(getServices().invoices.pay('c', JULY_2025, { ...PAYMENT, amount: 750 })).rejects.toThrow('Already paid');
    expect(await balances()).toEqual([510.1, 1010.1]);
  }, 30_000);

  const setOnline = (online: boolean) => {
    Object.defineProperty(navigator, 'onLine', { value: online, configurable: true });
    if (online) fake.goOnline();
    else fake.online = false;
  };

  it('pays offline and keeps the payment when it reconnects', async () => {
    await summary();
    await balances();
    setOnline(false);
    const { invoices, balance } = getServices();
    await invoices.close('c', JULY_2025, 800, PAYMENT);
    expect(await summary()).toMatchObject({ state: 'paid', total: 800, paidAmount: 500 });
    expect(await balance.load(['a'], NOW)).toEqual({ accounts: new Map([['a', 510.1]]), complete: true });
    setOnline(true);
    expect(await balances()).toEqual([510.1, 1010.1]);
  }, 30_000);

  it('offline without the history, says what it does not know instead of guessing', async () => {
    // Another device saved the balances, so this one did not download the past
    await balances();
    await openDevice();
    await balances();
    await summary();
    setOnline(false);
    const { invoices, balance } = getServices();
    await expect(invoices.close('c', { year: 2024, month: 1 }, 10)).rejects.toThrow('not on this device');
    await invoices.close('c', JULY_2025, 800, PAYMENT);
    // Never the partial sum without May
    expect(await balance.load(['a'], NOW)).toEqual({ accounts: new Map(), complete: false });
    setOnline(true);
    expect(await balances()).toEqual([510.1, 1010.1]);
  }, 30_000);

  it('lists what is closed and still to be paid, without reading purchases', async () => {
    const { invoices } = getServices();
    const may = { year: 2025, month: 5 };
    const june = { year: 2025, month: 6 };
    await invoices.close('c', may, 100);
    await invoices.close('c', june, 0);
    await invoices.close('c', JULY_2025, 800, PAYMENT);
    await getRepositories().creditCardsTransactions.saveAll([purchase(30, AUGUST_2025)]);
    await openDevice();
    const result = await getServices().invoices.loadUnpaid(['c'], [AUGUST_2025, JULY_2025, june, may]);
    expect(result.complete).toBe(true);
    expect(result.invoices).toMatchObject([{ month: may, state: 'closed', total: 100 }]);
    expect([...fake.local.keys()].some((path) => path.includes('/CreditCardRegistries/'))).toBe(false);
  }, 30_000);

  it('moves one installment, or it and the following ones, without changing the dates', async () => {
    const { creditCardsTransactions: entries } = getRepositories();
    const months = [7, 8, 9, 10].map((month) => ({ year: 2025, month }));
    const installments = months.map((month, index) => purchase(10 + index, month, { groupId: 'g', number: index + 1, total: 4 }));
    await entries.saveAll([...installments, purchase(99, AUGUST_2025, { groupId: 'other', number: 2, total: 4 })]);
    const values = async () => Promise.all([...months, { year: 2025, month: 11 }].map(async (month) => (
      (await summary(month)).entries.map(({ value }) => value).sort()
    )));

    await getServices().invoices.moveEntries((await summary(AUGUST_2025)).entries.filter(({ value }) => value === 11), 1, true);
    expect(await values()).toEqual([[10], [99], [11], [12], [13]]);
    await getServices().invoices.moveEntries((await summary({ year: 2025, month: 9 })).entries, -1, false);
    expect(await values()).toEqual([[10], [11, 99], [], [12], [13]]);
    expect((await summary(AUGUST_2025)).entries[0].date).toEqual(new Date(2025, 5, 20));
  }, 30_000);

  it('a credit goes to the next invoice without moving any account', async () => {
    await balances();
    const saved = savedBalances();
    await getServices().invoices.close('c', JULY_2025, -50);
    expect(await summary(AUGUST_2025)).toMatchObject({ carriedOver: -50, total: -50 });
    expect(await balances()).toEqual([1010.1, 1010.1]);
    expect(savedBalances()).toBe(saved);
  }, 30_000);

  it('tells which following installments stay because they are in an earlier invoice', async () => {
    const inMonth = (month: number, number: number) => purchase(10 + number, { year: 2025, month }, { groupId: 'g', number, total: 3 });
    await getRepositories().creditCardsTransactions.saveAll([inMonth(12, 1), inMonth(11, 2), inMonth(12, 3)]);
    const first = (await summary({ year: 2025, month: 12 })).entries.filter(({ value }) => value === 11);
    const left = await getServices().invoices.moveEntries(first, 1, true);
    expect(left.map(({ installment, month }) => [installment!.number, month])).toEqual([[2, 11]]);
    expect((await summary({ year: 2026, month: 1 })).entries.map(({ value }) => value).sort()).toEqual([11, 13]);
    expect((await summary({ year: 2025, month: 11 })).entries.map(({ value }) => value)).toEqual([12]);
  }, 30_000);

  it('does not move again an installment that another device moved meanwhile', async () => {
    const inMonth = (month: number, number: number) => purchase(10 + number, { year: 2025, month }, { groupId: 'g', number, total: 2 });
    await getRepositories().creditCardsTransactions.saveAll([inMonth(7, 1), inMonth(8, 2)]);
    const first = (await summary()).entries;
    expect(first).toHaveLength(1);
    // The screen still has it in July
    await getRepositories().creditCardsTransactions.set({ id: first[0].id, month: 10 } as any, true);
    const values = async (month: number) => (await summary({ year: 2025, month })).entries.map(({ value }) => value);
    await getServices().invoices.moveEntries([Object.assign(inMonth(7, 1), { id: first[0].id })], 1, true);
    expect([await values(7), await values(8), await values(9), await values(10)]).toEqual([[], [12], [], [11]]);
  }, 30_000);

  it('reads each month once for the current invoices, however many cards there are', async () => {
    const cards = ['c', 'd', 'e', 'f', 'g', 'h'].map((id) => new CreditCard(id, id, 0, 'Visa', 'a', 1, 10));
    const { creditCardsTransactions: entries, creditCardsInvoices: saved } = getRepositories();
    const [ofEntries, ofInvoices] = [vi.spyOn(entries, 'loadInvoiceMonth'), vi.spyOn(saved, 'loadInvoiceMonth')];
    let answers = 0;
    const found = await new Promise<Map<string, unknown>>((resolve, reject) => {
      const stop = getServices().invoices.watchCurrent(() => cards, (invoices) => {
        // The ones of this device, and then the answer of the server
        if (++answers < 2) return;
        stop();
        resolve(invoices);
      }, reject);
    });
    expect([...found.keys()]).toEqual(['c', 'd', 'e', 'f', 'g', 'h']);
    // On this device, on the server and at most once more for a change told meanwhile
    expect(ofEntries.mock.calls.length).toBeLessThanOrEqual(3);
    expect(ofInvoices.mock.calls.length % 2).toBe(0);
  }, 30_000);

  /** The totals of the current invoices, as the Home and the list of cards show them. */
  async function currentTotals(cards = [new CreditCard('c', 'C', 0, 'Visa', 'a', 1, 10)]) {
    let stop = () => {};
    const totals = await new Promise<Record<string, number>>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      stop = getServices().invoices.watchCurrent(() => cards, (invoices) => {
        clearTimeout(timer);
        // The last answer, after what is on this device and what the save tells
        timer = setTimeout(() => resolve(Object.fromEntries([...invoices].map(([id, { total }]) => [id, total]))), 150);
      }, reject);
    });
    stop();
    return totals;
  }
  const cardMonths = () => Object.keys(fake.server.get('Users/u/BalanceCache/card_c')?.balances ?? {}).sort();
  // The one a purchase made today goes to
  const CURRENT = { year: 2026, month: 8 };
  const NEXT = { year: 2026, month: 9 };

  it('saves the total of the open invoice, and then shows it without reading the purchases', async () => {
    const { creditCardsTransactions: entries } = getRepositories();
    await entries.saveAll([purchase(10.1, CURRENT), purchase(20.2, CURRENT)]);
    expect(await currentTotals()).toEqual({ c: 30.3 });
    expect(cardMonths()).toEqual(['2026-08']);
    const text = await encryptor.decryptText(fake.server.get('Users/u/BalanceCache/card_c')!.balances['2026-08']);
    expect(JSON.parse(text!)).toMatchObject({ units: 3030, calculatedAt: new Date().toISOString() });

    await openDevice();
    const read = vi.spyOn(getRepositories().creditCardsTransactions, 'loadInvoiceMonth');
    expect(await currentTotals()).toEqual({ c: 30.3 });
    expect(read).not.toHaveBeenCalled();
    // Nothing was written in the invoices, where a record would count as closed
    expect([...fake.server.keys()].filter((path) => path.includes('/CreditCardInvoices/'))).toEqual([]);
  }, 30_000);

  it('erases with a purchase the total of its month, and of both when it moves', async () => {
    const { creditCardsTransactions: entries } = getRepositories();
    const first = purchase(10, CURRENT);
    await entries.saveAll([first]);
    await currentTotals();
    const balancesBefore = savedBalances();

    await entries.set(purchase(5, NEXT));
    expect(cardMonths()).toEqual(['2026-08']);
    await entries.set(purchase(2, CURRENT));
    expect(cardMonths()).toEqual([]);
    expect(await currentTotals()).toEqual({ c: 12 });

    await entries.set({ id: first.id, description: 'other' } as any, true);
    expect(cardMonths()).toEqual(['2026-08']);
    await getServices().invoices.moveEntries([first], 1, false);
    expect(cardMonths()).toEqual([]);
    expect(await currentTotals()).toEqual({ c: 2 });
    await entries.delete((await summary(CURRENT)).entries[0].id);
    expect(await currentTotals()).toEqual({ c: 0 });
    expect(savedBalances()).toBe(balancesBefore);
  }, 30_000);

  it('shows a closed invoice from its record, and what the previous one left from its record', async () => {
    const { invoices } = getServices();
    await getRepositories().creditCardsTransactions.saveAll([purchase(10, CURRENT)]);
    expect(await currentTotals()).toEqual({ c: 10 });
    await invoices.close('c', { year: 2026, month: 7 }, 800, PAYMENT);
    expect(await currentTotals()).toEqual({ c: 310 });
    await invoices.close('c', CURRENT, 900);
    expect(await currentTotals()).toEqual({ c: 900 });
  }, 30_000);

  it('does not save a total summed offline', async () => {
    await getRepositories().creditCardsTransactions.saveAll([purchase(10, CURRENT)]);
    await currentTotals();
    setOnline(false);
    void getRepositories().creditCardsTransactions.set(purchase(5, CURRENT));
    expect(await currentTotals()).toEqual({ c: 15 });
    // The purchase erased it on this device and nothing was saved over it
    expect(Object.keys(fake.local.get('Users/u/BalanceCache/card_c')!.balances)).toEqual([]);
    setOnline(true);
    expect(await currentTotals()).toEqual({ c: 15 });
    expect(cardMonths()).toEqual(['2026-08']);
  }, 30_000);

  it('keeps the timeline equal to what left the account', async () => {
    await getServices().invoices.close('c', JULY_2025, 800, PAYMENT);
    const period = { start: new Date(2025, 6, 1), end: new Date(2025, 6, 31) };
    const release = getServices().timeline.holdPeriod(period);
    await getServices().timeline.loadPeriod(period);
    expect(getServices().timeline.getAccountItems({ period }).map(({ registry }) => registry.value)).toEqual([-500]);
    release();
    expect(new CreditCardInvoice('', '', NOW, 2026, 1, 5).paidAmount).toBe(5);
  }, 30_000);
});
