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
import getRepositories, { clearRepositories, getBalanceCache, resetRepositories, waitUntilReady } from '@repositories';
import { clearServices, getServices, resetServices } from '.';
import Encryptor from '../crypt/Encryptor';

const NOW = new Date(2026, 6, 20, 12);
const OLD = new Date(2020, 0, 1);

/** Real repositories and services over a simulated Firestore. */
describe('what may be saved in the cache of balances', () => {
  let fake: FakeFirestore;
  let encryptor: Encryptor;
  let hash: Awaited<ReturnType<typeof Encryptor.createHash>>;
  let push: ReturnType<typeof setInterval>;
  /** Balances are saved in the background, after they are given. */
  let saves: Promise<unknown>[];

  const put = async (path: string, data: object) => fake.remoteSet(`Users/u/${path}`, await encryptor.encrypt({ _updatedAt: OLD, ...data }));
  async function reopen() {
    await Promise.all(saves);
    clearServices();
    clearRepositories();
    resetServices('u', await resetRepositories('u', hash));
    const store = getBalanceCache();
    const save = store.save.bind(store);
    store.save = (...args) => {
      const saving = save(...args);
      saves.push(saving.catch(() => undefined));
      return saving;
    };
    await waitUntilReady('accounts', 'creditCards');
  }
  /** The same data on a device with nothing saved. */
  async function openDevice() {
    await Promise.all(saves);
    clearServices();
    clearRepositories();
    localStorage.clear();
    const { server } = fake;
    fake = holder.fake = new FakeFirestore();
    fake.server = server;
    await reopen();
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

  const until = async (condition: () => unknown) => { while (!await condition()) await new Promise((resolve) => setTimeout(resolve, 2)); };
  /** Reads the balances and checks them against every document on the server. */
  async function balances(date = NOW) {
    const { accounts, complete } = await getServices().balance.load(['a', 'b'], date);
    expect(complete).toBe(true);
    await Promise.all(saves);
    const { end } = getServices().timeline.period.getPeriodForDate(date);
    const direct: Record<string, number> = { a: 1000, b: 1000 };
    for (const [path, data] of fake.server) {
      if (path.split('/')[2] !== 'AccountsRegistries') continue;
      const item = await encryptor.decrypt(data) as any;
      if (!item._deletedAt && item.paid && item.date <= end) direct[item.accountId] += item.value;
    }
    for (const id of ['a', 'b']) expect(accounts.get(id)).toBeCloseTo(direct[id], 3);
    return [accounts.get('a'), accounts.get('b')];
  }
  const savedBalances = () => JSON.stringify([...fake.server].filter(([path]) => path.includes('/BalanceCache/')).sort());
  const savedMonths = (id = 'a') => Object.keys(fake.server.get(`Users/u/BalanceCache/${id}`)?.balances ?? {}).sort();

  const JUNE = new Date(2026, 5, 10);
  const JUNE_BALANCE = 1110.1;
  const june = (value: number, updatedAt: Date) => put('AccountsRegistries/june', {
    type: RegistryType.ACCOUNT, accountId: 'a', value, description: '', date: JUNE, paid: true, tags: [], _updatedAt: updatedAt,
  });
  /** What another device writes with an entry of June: the entry and, in the same write, the balances from June on go. */
  async function changeJuneElsewhere(value: number) {
    vi.setSystemTime(Date.now() + 60_000);
    await june(value, new Date());
    const path = 'Users/u/BalanceCache/a';
    const kept = Object.entries(fake.server.get(path)!.balances).filter(([month]) => month < '2026-06');
    fake.server.set(path, { balances: Object.fromEntries(kept) });
  }
  /** The entries cannot be read, while the cache of balances still arrives. */
  function breakEntries() {
    const { getDocs } = fake.api;
    fake.api.getDocs = async (ref: any) => {
      if (/AccountsRegistries|CreditCardInvoices/.test(ref.path)) throw new Error('unavailable');
      return getDocs(ref);
    };
    return () => { fake.api.getDocs = getDocs; };
  }

  it('leaves every month saved, and after a change of another device sums and saves from there', async () => {
    await june(100, OLD);
    await openDevice();
    expect(await balances()).toEqual([JUNE_BALANCE, 1010.1]);
    const all = savedMonths();
    expect(all.slice(-3)).toEqual(['2026-05', '2026-06', '2026-07']);

    await changeJuneElsewhere(500);
    await until(() => fake.local.get('Users/u/BalanceCache/a')?.balances['2026-06'] === undefined);
    expect(await balances()).toEqual([JUNE_BALANCE + 400, 1010.1]);
    expect(savedMonths()).toEqual(all);
    await openDevice();
    expect(await balances(JUNE)).toEqual([JUNE_BALANCE + 400, 1010.1]);
  }, 30_000);

  it('saves nothing while what another device changed cannot be read', async () => {
    await june(100, OLD);
    await openDevice();
    await balances();
    await changeJuneElsewhere(500);
    const repair = breakEntries();
    await reopen();
    const before = savedBalances();
    await getServices().balance.load(['a', 'b'], NOW);
    await Promise.all(saves);
    expect(savedBalances()).toBe(before);

    repair();
    expect(await balances()).toEqual([JUNE_BALANCE + 400, 1010.1]);
  }, 30_000);

  it('does not save what was summed offline, and saves it when the internet is back', async () => {
    await june(100, OLD);
    await openDevice();
    await balances();
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    fake.online = false;
    await getRepositories().accountTransactions.set({ id: 'june', value: 300 } as any, true);
    const before = savedBalances();
    expect((await getServices().balance.load(['a', 'b'], NOW)).accounts.get('a')).toBe(JUNE_BALANCE + 200);
    await Promise.all(saves);
    expect(savedBalances()).toBe(before);

    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    fake.goOnline();
    await until(() => savedMonths().at(-1)! < '2026-06');
    expect(await balances()).toEqual([JUNE_BALANCE + 200, 1010.1]);
    expect(savedMonths().slice(-2)).toEqual(['2026-06', '2026-07']);
  }, 30_000);

  it('does not save a sum that started before a change made here', async () => {
    await june(100, OLD);
    await openDevice();
    const loading = getServices().balance.load(['a', 'b'], NOW);
    await getRepositories().accountTransactions.set({ id: 'june', value: 300 } as any, true);
    await loading;
    expect(await balances()).toEqual([JUNE_BALANCE + 200, 1010.1]);
    await openDevice();
    expect(await balances()).toEqual([JUNE_BALANCE + 200, 1010.1]);
  }, 30_000);
});
