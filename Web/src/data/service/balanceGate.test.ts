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
import getRepositories, { clearRepositories, getBalanceSnapshots, resetRepositories, waitUntilReady } from '@repositories';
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
  /** Balances are saved in the background, after they are given. */
  let saves: Promise<unknown>[];

  const put = async (path: string, data: object) => fake.remoteSet(`Users/u/${path}`, await encryptor.encrypt({ _updatedAt: OLD, ...data }));
  async function reopen() {
    await Promise.all(saves);
    clearServices();
    clearRepositories();
    resetServices('u', await resetRepositories('u', hash));
    const store = getBalanceSnapshots();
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
  /** What this device wrote is already in the counters it received. */
  const ownChangesCounted = () => until(() => !(getBalanceSnapshots() as any).hasUnseen('a', '2026-07'));
  const isJuneSaved = async () => '2026-06' in (await getBalanceSnapshots().open(['a'])).get('a')!.months;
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
  const savedBalances = () => JSON.stringify([...fake.server].filter(([path]) => path.includes('/BalanceSnapshots/')).sort());

  const JUNE = new Date(2026, 5, 10);
  const JUNE_BALANCE = 1110.1;
  const june = (value: number, updatedAt: Date) => put('AccountsRegistries/june', {
    type: RegistryType.ACCOUNT, accountId: 'a', value, description: '', date: JUNE, paid: true, tags: [], _updatedAt: updatedAt,
  });
  /** What another device writes with an entry of June. Older versions of the app do not count their changes. */
  async function changeJuneElsewhere(value: number, withCounter: boolean, updatedAt = new Date(NOW.getTime() + 60_000)) {
    await june(value, updatedAt);
    if (!withCounter) return;
    const path = 'Users/u/BalanceSnapshots/a';
    const saved = fake.server.get(path)!;
    const [config] = Object.keys(saved.changes ?? { '1start': {} });
    const months = saved.changes?.[config] ?? {};
    const revision = getBalanceSnapshots().getRevision('a', '2026-06');
    fake.server.set(path, { ...saved, changes: { ...saved.changes, [config]: { ...months, '2026-06': (months['2026-06'] ?? 0) + 1 } } });
    await until(() => getBalanceSnapshots().getRevision('a', '2026-06') !== revision);
  }
  /** The entries cannot be read, while the counters still arrive. */
  function breakEntries({ canCount = false } = {}) {
    const { getDocs, getCountFromServer } = fake.api;
    const refuse = (original: any) => async (ref: any) => {
      if (/AccountsRegistries|CreditCardInvoices/.test(ref.path)) throw new Error('unavailable');
      return original(ref);
    };
    Object.assign(fake.api, { getDocs: refuse(getDocs), getCountFromServer: canCount ? getCountFromServer : refuse(getCountFromServer) });
    return () => Object.assign(fake.api, { getDocs, getCountFromServer });
  }

  it.each([['counted', true], ['not counted, by an older version', false]])('never keeps nor saves June while a change of another device cannot be read (%s)', async (_, withCounter) => {
    await june(100, OLD);
    await openDevice();
    expect(await balances(JUNE)).toEqual([JUNE_BALANCE, 1010.1]);
    // A change here in May discards June, which then has to be saved again
    await getRepositories().accountTransactions.set({ id: 'a', value: 20.1 } as any, true);
    await ownChangesCounted();

    await changeJuneElsewhere(500, withCounter);
    const repair = breakEntries();
    vi.setSystemTime(NOW.getTime() + 2 * 60_000);
    const before = savedBalances();
    expect((await getServices().balance.load(['a', 'b'], JUNE)).accounts.get('a')).toBe(JUNE_BALANCE + 10);
    await Promise.all(saves);
    expect(savedBalances()).toBe(before);

    repair();
    expect(await balances(JUNE)).toEqual([JUNE_BALANCE + 410, 1010.1]);
    await openDevice();
    expect(await balances(JUNE)).toEqual([JUNE_BALANCE + 410, 1010.1]);
  }, 30_000);

  it.each([['the whole history', '0000-00'], ['June', '2026-06']])('does not save June when the server only tells how many entries it has (sums %s)', async (_, firstMissing) => {
    await june(100, OLD);
    await openDevice();
    // The second time every month already has its counter on this device
    for (let time = 0; time < 2; time++) {
      await reopen();
      await balances(JUNE);
      // As when the app was closed before saving
      for (const id of ['a', 'b']) {
        const path = `Users/u/BalanceSnapshots/${id}`;
        const saved = fake.server.get(path)!;
        const kept = Object.entries(saved.balances).filter(([month]) => month < firstMissing);
        fake.server.set(path, { ...saved, balances: Object.fromEntries(kept) });
      }
      await until(async () => !await isJuneSaved());
    }
    // Same number of entries and no counter: only the recent changes, which cannot be read, would tell
    await changeJuneElsewhere(500, false);
    const repair = breakEntries({ canCount: true });
    vi.setSystemTime(NOW.getTime() + 60 * 60_000);
    await reopen();
    const before = savedBalances();
    await getServices().balance.load(['a', 'b'], JUNE);
    await Promise.all(saves);
    expect(savedBalances()).toBe(before);

    repair();
    expect(await balances(JUNE)).toEqual([JUNE_BALANCE + 400, 1010.1]);
  }, 30_000);

  it('reads June again by its counter when the clock of the other device is late', async () => {
    await june(100, OLD);
    await openDevice();
    await balances(JUNE);
    // The date of the change is older than what this device already has
    await changeJuneElsewhere(500, true, OLD);
    expect(await balances(JUNE)).toEqual([JUNE_BALANCE + 400, 1010.1]);
    await openDevice();
    expect(await balances(JUNE)).toEqual([JUNE_BALANCE + 400, 1010.1]);
  }, 30_000);

  it('reads June again when it was downloaded before its counter was known', async () => {
    await june(100, OLD);
    await openDevice();
    await balances(JUNE);
    await Promise.all(saves);
    for (const key of Object.keys(localStorage)) {
      const state = localStorage.getItem(key)!;
      if (state.includes('"2026-06"')) localStorage.setItem(key, state.replace(/"2026-06":"[^"]*",?/g, ''));
    }
    // The late clock hides the change from what is brought as recent
    await changeJuneElsewhere(500, true, OLD);
    await reopen();
    expect(await balances(JUNE)).toEqual([JUNE_BALANCE + 400, 1010.1]);
  }, 30_000);

  it('refuses a saved balance whose counter changes while it is being opened', async () => {
    await june(100, OLD);
    await openDevice();
    await balances(JUNE);
    await until(isJuneSaved);
    // From here on the listener only tells something in the middle of open()
    clearInterval(push);
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    fake.online = false;
    await getRepositories().accountTransactions.set({ id: 'june', value: 300 } as any, true);
    const store = getBalanceSnapshots() as any;
    const decode = store.decode.bind(store);
    store.decode = async (text: string) => {
      const balance = await decode(text);
      fake.push();
      return balance;
    };
    const load = async () => [...(await getServices().balance.load(['a', 'b'], JUNE)).accounts.values()];
    expect(await load()).toEqual([JUNE_BALANCE + 200, 1010.1]);
    // Nor is it kept for the next time
    expect(await load()).toEqual([JUNE_BALANCE + 200, 1010.1]);
  }, 30_000);

  it('sums again, when back online, what was summed offline without an entry already counted', async () => {
    await june(100, OLD);
    await openDevice();
    await balances(JUNE);
    // The counter arrives, and the connection drops before the entry does
    await changeJuneElsewhere(500, true);
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    fake.online = false;
    expect((await getServices().balance.load(['a', 'b'], JUNE)).accounts.get('a')).toBe(JUNE_BALANCE);

    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    fake.goOnline();
    vi.setSystemTime(NOW.getTime() + 2 * 60_000);
    // July closes on top of June, and what it saves is what other devices will show
    const august = new Date(2026, 7, 5, 12);
    vi.setSystemTime(august);
    expect(await balances(august)).toEqual([JUNE_BALANCE + 400, 1010.1]);
    await openDevice();
    expect(await balances(JUNE)).toEqual([JUNE_BALANCE + 400, 1010.1]);
  }, 30_000);
});
