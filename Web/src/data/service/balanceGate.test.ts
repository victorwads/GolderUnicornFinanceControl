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

import { RegistryType } from '@models';
import getRepositories, { clearRepositories, resetRepositories, waitUntilReady } from '@repositories';
import { clearServices, getServices, resetServices } from '.';
import Encryptor from '../crypt/Encryptor';

const NOW = new Date(2026, 6, 20, 12);
const OLD = new Date(2020, 0, 1);

/** Real repositories and services over a simulated Firestore. */
describe('what may be saved as the balance of a closed month', () => {
  let fake: FakeFirestore;
  let encryptor: Encryptor;
  let hash: Awaited<ReturnType<typeof Encryptor.createHash>>;
  let push: ReturnType<typeof setInterval>;

  const put = async (path: string, data: object) => fake.remoteSet(`Users/u/${path}`, await encryptor.encrypt({ _updatedAt: OLD, ...data }));
  /** The same data on a device with nothing saved. */
  async function openDevice() {
    clearServices();
    clearRepositories();
    localStorage.clear();
    const { server } = fake;
    fake = holder.fake = new FakeFirestore();
    fake.server = server;
    resetServices('u', await resetRepositories('u', hash));
    await waitUntilReady('accounts', 'creditCards');
  }

  beforeEach(async () => {
    if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    ['log', 'warn', 'error'].forEach((level) => vi.spyOn(console, level as 'log').mockImplementation(() => undefined));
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
  afterEach(() => {
    clearInterval(push);
    clearServices();
    clearRepositories();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const settle = () => new Promise((resolve) => setTimeout(resolve, 60));
  /** Reads the balances and checks them against every document on the server. */
  async function balances(date = NOW) {
    // The listener of the saved balances brings the counters written by the transaction
    await settle();
    const { accounts, complete } = await getServices().balance.load(['a', 'b'], date);
    expect(complete).toBe(true);
    await settle();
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
  const savedBalances = () => JSON.stringify([...fake.server].filter(([path]) => path.includes('/BalanceSnapshots/')).sort());

  const JUNE = new Date(2026, 5, 10);
  const JUNE_BALANCE = 1110.1;
  const june = (value: number, updatedAt: Date) => put('AccountsRegistries/june', {
    type: RegistryType.ACCOUNT, accountId: 'a', value, description: '', date: JUNE, paid: true, tags: [], _updatedAt: updatedAt,
  });
  /** What another device writes with an entry of June. Older versions of the app do not count their changes. */
  async function changeJuneElsewhere(value: number, withCounter: boolean) {
    await june(value, new Date(NOW.getTime() + 60_000));
    if (!withCounter) return;
    const path = 'Users/u/BalanceSnapshots/a';
    const saved = fake.server.get(path)!;
    const [config] = Object.keys(saved.changes ?? { '1start': {} });
    const months = saved.changes?.[config] ?? {};
    fake.server.set(path, { ...saved, changes: { ...saved.changes, [config]: { ...months, '2026-06': (months['2026-06'] ?? 0) + 1 } } });
  }
  /** The entries cannot be read, while the counters still arrive. */
  function breakEntries() {
    const { getDocs, getCountFromServer } = fake.api;
    const refuse = (original: any) => async (ref: any) => {
      if (/AccountsRegistries|CreditCardInvoices/.test(ref.path)) throw new Error('unavailable');
      return original(ref);
    };
    Object.assign(fake.api, { getDocs: refuse(getDocs), getCountFromServer: refuse(getCountFromServer) });
    return () => Object.assign(fake.api, { getDocs, getCountFromServer });
  }

  it.each([['counted', true], ['not counted, by an older version', false]])('never keeps nor saves June while a change of another device cannot be read (%s)', async (_, withCounter) => {
    await june(100, OLD);
    await openDevice();
    expect(await balances(JUNE)).toEqual([JUNE_BALANCE, 1010.1]);
    // A change here in May discards June, which then has to be saved again
    await getRepositories().accountTransactions.set({ id: 'a', value: 20.1 } as any, true);
    await settle();

    await changeJuneElsewhere(500, withCounter);
    const repair = breakEntries();
    vi.setSystemTime(NOW.getTime() + 2 * 60_000);
    await settle();
    const before = savedBalances();
    expect((await getServices().balance.load(['a', 'b'], JUNE)).accounts.get('a')).toBe(JUNE_BALANCE + 10);
    await settle();
    expect(savedBalances()).toBe(before);

    repair();
    expect(await balances(JUNE)).toEqual([JUNE_BALANCE + 410, 1010.1]);
    await openDevice();
    expect(await balances(JUNE)).toEqual([JUNE_BALANCE + 410, 1010.1]);
  }, 30_000);
});
