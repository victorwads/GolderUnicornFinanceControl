import { webcrypto } from 'crypto';
import { act, render, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeFirestore } from '../../data/repositories/testing/fakeFirestore';

const holder = vi.hoisted(() => ({ fake: null as any }));
vi.mock('firebase/firestore', async (original) => {
  const names = ['getFirestore', 'collection', 'doc', 'where', 'or', 'and', 'limit', 'query', 'getDocs', 'getDocsFromCache', 'getDoc',
    'getDocFromCache', 'getCountFromServer', 'setDoc', 'deleteDoc', 'writeBatch', 'onSnapshot', 'runTransaction', 'orderBy'];
  return {
    ...(await original<object>()),
    ...Object.fromEntries(names.map((name) => [name, (...args: any[]) => holder.fake.api[name](...args)])),
  };
});
vi.mock('../../data/repositories/ResourcesUseRepositoryShared', async (original) => ({ ...(await original<object>()), addResourceUse: vi.fn() }));

import { AccountsRegistry, RegistryType } from '@models';
import getRepositories, { clearRepositories, getBalanceSnapshots, resetRepositories, waitUntilReady } from '@repositories';
import { clearServices, getServices, resetServices } from '@services';
import Encryptor from '../../data/crypt/Encryptor';
import { BalanceValue } from '@components/BalanceValue';
import Home from '@layouts/core/Home';
import { useCategoriesListModel } from '../categories/CategoriesList.model';
import { useCreditCardsListModel } from '../credit-cards/CreditCardsList.model';
import { useAccountsListModel } from '../accounts/AccountsList.model';
import { useHomeModel } from './Home.model';
import { useTimelineModel } from './Timeline.model';

const NOW = new Date(2026, 6, 20, 12);
const OLD = new Date(2020, 0, 1);
const MONTHS = 30;
const originalZone = process.env.TZ;
const wrapper = (path = '/') => ({ children }: { children: ReactNode }) => <MemoryRouter initialEntries={[path]}>{children}</MemoryRouter>;

/** Counts every document that reaches the device, by any query or listener. */
describe('reads of the screens, with the real repositories', () => {
  let fake: FakeFirestore;
  let encryptor: Encryptor;
  let hash: Awaited<ReturnType<typeof Encryptor.createHash>>;
  let push: ReturnType<typeof setInterval>;

  const put = async (path: string, data: object) => fake.remoteSet(`Users/u/${path}`, await encryptor.encrypt({ _updatedAt: OLD, ...data }));
  const received = (collection: string) => [...fake.local.keys()].filter((path) => path.startsWith(`Users/u/${collection}/`))
    .map((path) => path.split('/').pop()!).sort();
  const dateOf = (month: number, day = 10) => new Date(2026, 6 - month, day, 12);

  const LARGE = ['AccountsRegistries', 'CreditCardInvoices', 'CreditCardRegistries'];
  /** Reads and listeners of a whole large collection, which cost one read per entry of the history. */
  function watchWholeReads() {
    const found: string[] = [];
    for (const name of ['getDocs', 'onSnapshot'] as const) {
      const original = fake.api[name] as (...args: any[]) => any;
      (fake.api as any)[name] = (ref: any, ...args: any[]) => {
        if (ref.conditions?.length === 0 && LARGE.some((collection) => ref.path.endsWith(`/${collection}`))) found.push(`${name} ${ref.path}`);
        return original(ref, ...args);
      };
    }
    return found;
  }
  const reopen = async () => {
    clearServices();
    clearRepositories();
    resetServices('u', await resetRepositories('u', hash));
  };

  const goOffline = async () => {
    // The simulated listener would go on bringing what is on the server
    clearInterval(push);
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    fake.online = false;
  };
  const goOnline = () => act(async () => {
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    fake.goOnline();
    clearInterval(push);
    push = setInterval(() => fake.push(), 5);
    window.dispatchEvent(new Event('online'));
  });
  /** The app opened on a device with nothing saved. */
  async function openNewDevice() {
    clearServices();
    clearRepositories();
    localStorage.clear();
    const { server } = fake;
    fake = holder.fake = new FakeFirestore();
    fake.server = server;
    resetServices('u', await resetRepositories('u', hash));
  }

  beforeEach(async () => {
    process.env.TZ = 'America/Sao_Paulo';
    if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    (globalThis as any).CurrentLangInfo = { short: 'pt-BR', name: 'Pessoa' };
    ['log', 'warn', 'error'].forEach((level) => vi.spyOn(console, level as 'log').mockImplementation(() => undefined));

    fake = holder.fake = new FakeFirestore();
    hash = await Encryptor.createHash('password');
    encryptor = new Encryptor(1);
    await encryptor.initWithHash(hash);
    await put('Accounts/a', { name: 'A', initialBalance: 100, includeInTotal: true, archived: false, bankId: '' });
    await put('Accounts/b', { name: 'B', initialBalance: 0.5, includeInTotal: true, archived: false, bankId: '' });
    await put('CreditCards/c', { name: 'C', brand: 'Visa', accountId: 'a', closingDay: 1, dueDay: 10 });
    for (let month = 0; month < MONTHS; month++) {
      await put(`AccountsRegistries/a${month}`, { type: RegistryType.ACCOUNT, accountId: 'a', value: 10.1, description: `a${month}`, date: dateOf(month), paid: true, tags: [] });
      await put(`AccountsRegistries/b${month}`, { type: RegistryType.ACCOUNT, accountId: 'b', value: -1, description: `b${month}`, date: dateOf(month, 1), paid: true, tags: [] });
      await put(`CreditCardInvoices/i${month}`, {
        cardId: 'c', invoiceDate: dateOf(month), year: dateOf(month).getFullYear(), month: dateOf(month).getMonth() + 1,
        value: 2, paidValue: 2, paymentDate: dateOf(month, 5), paymentAccountId: 'a',
      });
      await put(`CreditCardRegistries/r${month}`, { cardId: 'c', value: 2, date: dateOf(month), year: 2026, month: 1, description: 'x', tags: [] });
    }
    // The current invoice: a purchase made today goes to August
    await put('CreditCardRegistries/current', { cardId: 'c', value: 2, date: NOW, year: 2026, month: 8, description: 'x', tags: [] });
    push = setInterval(() => fake.push(), 5);
    await openNewDevice();
  });
  afterEach(() => {
    clearInterval(push);
    clearServices();
    clearRepositories();
    vi.useRealTimers();
    vi.restoreAllMocks();
    process.env.TZ = originalZone ?? 'UTC';
  });

  const A = 100 + MONTHS * 10.1 - MONTHS * 2;
  const B = 0.5 - MONTHS;
  async function openHome() {
    const view = renderHook(useHomeModel, { wrapper: wrapper() });
    await waitFor(() => expect(view.result.current.totalBalance).toBeCloseTo(A + B, 3), { timeout: 5000 });
    await waitFor(() => expect(view.result.current.totalInvoices).toBe(2));
    return view;
  }
  const savedMonths = () => Object.keys(fake.server.get('Users/u/BalanceSnapshots/a')?.balances ?? {});

  it('the Home reads only the saved balances and the current month', async () => {
    const first = await openHome();
    expect(received('AccountsRegistries')).toHaveLength(MONTHS * 2);
    await waitFor(() => expect(savedMonths().length).toBeGreaterThanOrEqual(MONTHS - 1));
    first.unmount();

    await openNewDevice();
    const { result } = await openHome();
    expect(result.current.accounts.map(({ balance }) => balance)).toEqual([expect.closeTo(A, 3), expect.closeTo(B, 3)]);
    expect(received('AccountsRegistries')).toEqual(['a0', 'b0']);
    expect(received('CreditCardInvoices')).toEqual(['i0']);
    expect(received('CreditCardRegistries')).toEqual(['current']);
    // Nor from the device to the memory
    expect(getRepositories().accountTransactions.getCache(true).every(({ date }) => date >= new Date(2026, 6, 1))).toBe(true);
  }, 20_000);

  it('a new entry updates the Home without reading past months', async () => {
    const first = await openHome();
    await waitFor(() => expect(savedMonths().length).toBeGreaterThanOrEqual(MONTHS - 1));
    first.unmount();
    await openNewDevice();
    const { result } = await openHome();
    await act(async () => {
      await getRepositories().accountTransactions.set(new AccountsRegistry('', RegistryType.ACCOUNT, 'a', 7, 'novo', NOW, true));
    });
    await waitFor(() => expect(result.current.totalBalance).toBeCloseTo(A + B + 7, 3));
    expect(received('AccountsRegistries')).toHaveLength(3);
  }, 20_000);

  it('editing a past month does not read again the months after it', async () => {
    const home = await openHome();
    await waitFor(() => expect(savedMonths().length).toBeGreaterThanOrEqual(MONTHS - 1));
    await waitFor(() => expect(getBalanceSnapshots().getChangeCount('2026-07')).not.toBeNull());
    const reads: number[] = [];
    const getDocs = fake.api.getDocs;
    (fake.api as any).getDocs = async (ref: any) => {
      const snap = await getDocs(ref);
      if (LARGE.some((collection) => ref.path.endsWith(`/${collection}`))) reads.push(snap.docs.length);
      return snap;
    };
    await act(async () => {
      await getRepositories().accountTransactions.set({ id: 'a11', value: 20.1 } as any, true);
    });
    await waitFor(() => expect(home.result.current.totalBalance).toBeCloseTo(A + B + 10, 3));
    // Saved again, so that the next opening starts from the last closed month
    await waitFor(() => expect(savedMonths()).toContain('2026-06'), { timeout: 5000 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(reads.reduce((sum, count) => sum + count, 0)).toBe(0);
    home.unmount();
  }, 20_000);

  it('opening the app again, later, does not read or listen to the history', async () => {
    const first = await openHome();
    await waitFor(() => expect(savedMonths().length).toBeGreaterThanOrEqual(MONTHS - 1));
    first.unmount();
    await openNewDevice();
    (await openHome()).unmount();

    vi.setSystemTime(NOW.getTime() + 31 * 60 * 1000);
    const wholeReads = watchWholeReads();
    fake.serverReads = [];
    await reopen();
    const home = await openHome();
    const timeline = renderHook(useTimelineModel, { wrapper: wrapper('/timeline') });
    await waitFor(() => expect(timeline.result.current.summary?.balance).toBeCloseTo(A + B, 3));
    await waitFor(() => expect(timeline.result.current.isLoading).toBe(false));
    expect(wholeReads).toEqual([]);
    expect(received('AccountsRegistries')).toEqual(['a0', 'b0']);
    // Accounts, cards, banks and categories: nothing that grows with the history
    expect(fake.serverReads.reduce((sum, count) => sum + count, 0)).toBeLessThan(10);
    home.unmount();
    timeline.unmount();
  }, 20_000);

  it('never shows a partial balance as the current one on a device without the history', async () => {
    const first = await openHome();
    await waitFor(() => expect(savedMonths().length).toBeGreaterThanOrEqual(MONTHS - 1));
    first.unmount();
    await openNewDevice();
    const home = await openHome();
    expect(home.result.current.balanceStatus).toBe('current');

    // Offline, the payment discards the saved balances, and the past is not here to be summed
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    fake.online = false;
    await act(async () => {
      await getServices().invoices.close('c', { year: 2026, month: 8 }, 100, { accountId: 'a', date: NOW, amount: 50 });
    });
    await waitFor(() => expect(home.result.current.balanceStatus).toBe('outdated'));
    expect(home.result.current.totalBalance).toBeCloseTo(A + B, 3);
    home.unmount();

    await reopen();
    const views = [
      renderHook(useHomeModel, { wrapper: wrapper() }),
      renderHook(useAccountsListModel, { wrapper: wrapper('/accounts') }),
      renderHook(useTimelineModel, { wrapper: wrapper('/timeline') }),
    ] as const;
    const [again, list, timeline] = views;
    for (const { result } of views) await waitFor(() => expect(result.current.balanceStatus).toBe('unavailable'));
    expect(again.result.current.totalBalance).toBeNull();
    expect(list.result.current.accounts.every(({ balance }) => balance === null)).toBe(true);
    expect(timeline.result.current.summary?.balance ?? null).toBeNull();

    await act(async () => {
      Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
      fake.goOnline();
      window.dispatchEvent(new Event('online'));
    });
    for (const { result } of views) await waitFor(() => expect(result.current.balanceStatus).toBe('current'), { timeout: 5000 });
    expect(again.result.current.totalBalance).toBeCloseTo(A + B - 50, 3);
    expect(timeline.result.current.summary?.balance).toBeCloseTo(A + B - 50, 3);
    views.forEach(({ unmount }) => unmount());
  }, 20_000);

  it('a balance that is not current always says so', () => {
    const text = (status: 'current' | 'outdated' | 'unavailable' | 'loading') => {
      const { container, unmount } = render(<BalanceValue value={500} status={status} />);
      const found = container.textContent!;
      unmount();
      return found;
    };
    expect(text('current')).toMatch(/^R\$\s500,00$/);
    expect(text('outdated')).toContain(Lang.timeline.balanceOutdated);
    expect(text('unavailable')).toBe(Lang.timeline.balanceUnavailable);
    expect(text('loading')).toBe('');
  });

  it.each(['saved', 'only in memory'])('a large import in past months never leaves an old balance (%s)', async (mode) => {
    if (mode === 'only in memory') vi.spyOn(getBalanceSnapshots(), 'open').mockRejectedValue(new Error('permission-denied'));
    await waitUntilReady('accounts');
    const { balance } = getServices();
    const total = async () => [...(await balance.load(['a', 'b'], NOW)).accounts.values()].reduce((sum, value) => sum + value, 0);
    expect(await total()).toBeCloseTo(A + B, 3);

    const { accountTransactions } = getRepositories();
    const imported = Array.from({ length: 900 }, (_, index) => (
      new AccountsRegistry(accountTransactions.newId(), RegistryType.ACCOUNT, 'a', 1, 'importado', dateOf(1 + index % 20, 15), true)
    ));
    let isDone = false;
    const saving = accountTransactions.saveAll(imported).finally(() => { isDone = true; });
    // Screens keep asking while the import is being written
    while (!isDone) {
      await total();
      await new Promise((resolve) => setTimeout(resolve));
    }
    await saving;
    expect(await total()).toBeCloseTo(A + B + 900, 3);

    // The second batch is refused: only what was saved counts
    const more = imported.map(({ date }) => new AccountsRegistry(accountTransactions.newId(), RegistryType.ACCOUNT, 'a', 1, 'recusado', date, true));
    const commit = fake.api.writeBatch;
    let batches = 0;
    (fake.api as any).writeBatch = () => {
      const batch = commit();
      return { ...batch, commit: async () => {
        if (++batches === 2) fake.writeError = new Error('refused');
        try { return await batch.commit(); } finally { fake.writeError = null; }
      } };
    };
    await expect(accountTransactions.saveAll(more)).rejects.toThrow('refused');
    const present = [...fake.server.keys()].filter((path) => more.some(({ id }) => id && path.endsWith(`/${id}`))).length;
    expect(present).toBeGreaterThan(0);
    expect(present).toBeLessThan(900);
    expect(await total()).toBeCloseTo(A + B + 900 + present, 3);
  }, 60_000);

  it('the timeline reads one month at a time, keeps the screen and does not read it twice', async () => {
    const first = await openHome();
    await waitFor(() => expect(savedMonths().length).toBeGreaterThanOrEqual(MONTHS - 1));
    first.unmount();
    await openNewDevice();

    const { result } = renderHook(useTimelineModel, { wrapper: wrapper('/timeline') });
    const titles = () => Object.values(result.current.timelineData ?? {}).flat().map(({ title }) => title).filter((title) => /^[ab]\d/.test(title)).sort();
    await waitFor(() => expect(titles()).toEqual(['a0', 'b0']));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    await waitFor(() => expect(result.current.summary?.balance).toBeCloseTo(A + B, 3));

    act(() => result.current.goToPreviousMonth());
    expect(result.current.timelineData).not.toBeNull();
    expect(titles()).toEqual(['a0', 'b0']);
    await waitFor(() => expect(titles()).toEqual(['a1', 'b1']));
    await waitFor(() => expect(result.current.summary?.balance).toBeCloseTo(A + B - 10.1 + 1 + 2, 3));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.history.status).toBe('complete');
    expect(received('AccountsRegistries')).toEqual(['a0', 'a1', 'b0', 'b1']);

    // Back to a month already read, without internet
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    fake.online = false;
    act(() => result.current.goToNextMonth());
    await waitFor(() => expect(titles()).toEqual(['a0', 'b0']));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.history.status).toBe('complete');

    // And a month that was never read says so
    act(() => result.current.goToPreviousMonth());
    await waitFor(() => expect(titles()).toEqual(['a1', 'b1']));
    act(() => result.current.goToPreviousMonth());
    await waitFor(() => expect(result.current.history.status).toBe('offline'));
    expect(result.current.isLoading).toBe(false);
    expect(titles()).toEqual([]);

    // Back online, the month arrives and the notice goes away without touching the screen
    await goOnline();
    await waitFor(() => expect(result.current.history.status).toBe('complete'));
    expect(titles()).toEqual(['a2', 'b2']);
  }, 20_000);

  it.each(['with data', 'new account'])('on a device that never had the data and is offline, does not show zeros (%s)', async (kind) => {
    if (kind === 'new account') fake.server.clear();
    await openNewDevice();
    await goOffline();
    const home = renderHook(useHomeModel, { wrapper: wrapper() });
    const accounts = renderHook(useAccountsListModel, { wrapper: wrapper('/accounts') });
    const cards = renderHook(useCreditCardsListModel, { wrapper: wrapper('/creditcards') });
    const categories = renderHook(useCategoriesListModel, { wrapper: wrapper('/categories') });
    const statuses = () => [home.result.current.accountsStatus, home.result.current.cardsStatus, home.result.current.invoicesStatus,
      accounts.result.current.status, cards.result.current.status, categories.result.current.status];
    await waitFor(() => expect(statuses()).toEqual(Array(6).fill('missing')));
    expect(home.result.current).toMatchObject({ totalInvoices: null, totalBalance: null, balanceStatus: 'unavailable' });
    const screen = render(<Home model={home.result.current} />, { wrapper: wrapper() });
    expect(screen.container.textContent).not.toMatch(/\b0 |0,00/);
    expect(screen.getAllByText(Lang.timeline.notOnDevice, { exact: false }).length).toBeGreaterThanOrEqual(4);
    screen.unmount();

    // What the server confirms is shown, even when it is zero
    await goOnline();
    await waitFor(() => expect(statuses()).toEqual(Array(6).fill('known')), { timeout: 10_000 });
    await waitFor(() => expect(home.result.current.balanceStatus).toBe('current'), { timeout: 5000 });
    const count = kind === 'new account' ? 0 : 2;
    expect(home.result.current.accounts).toHaveLength(count);
    await waitFor(() => expect(home.result.current.totalInvoices).toBe(count));
    if (count > 0) expect(home.result.current.totalBalance).toBeCloseTo(A + B, 3);
    else expect(home.result.current.totalBalance).toBe(0);
    [home, accounts, cards, categories].forEach(({ unmount }) => unmount());
  }, 30_000);

  it.each([['refused', false], ['read again when allowed', true]])('a new attempt asks only for what is missing of the month (%s)', async (_, isRepaired) => {
    // With the balances saved, only the month is read
    const first = await openHome();
    await waitFor(() => expect(savedMonths().length).toBeGreaterThanOrEqual(MONTHS - 1));
    first.unmount();
    await openNewDevice();
    // The balance on the same screen has its own reads
    vi.spyOn(getServices().balance, 'watch').mockReturnValue(() => undefined);
    const getDocs = fake.api.getDocs;
    let isRefused = true;
    const queries: string[] = [];
    const documents: string[] = [];
    (fake.api as any).getDocs = async (ref: any) => {
      const name = ref.path.split('/').pop();
      if (LARGE.includes(name)) queries.push(name);
      if (isRefused && name === 'AccountsRegistries') throw Object.assign(new Error('refused'), { code: 'permission-denied' });
      const snap = await getDocs(ref);
      if (LARGE.includes(name)) documents.push(...snap.docs.map(({ id }: any) => id));
      return snap;
    };
    const timeline = renderHook(useTimelineModel, { wrapper: wrapper('/timeline') });
    await waitFor(() => expect(timeline.result.current.history.status).toBe('failed'));
    // The payments of the month did arrive, but the sums need the entries too
    expect([...new Set(documents)]).toEqual(['i0']);
    expect(timeline.result.current.areTotalsMissing).toBe(true);
    await waitFor(() => expect(timeline.result.current.isLoading).toBe(false));

    // One attempt is one query, and none of the documents already here
    queries.length = documents.length = 0;
    isRefused = !isRepaired;
    await goOnline();
    await waitFor(() => expect(queries).not.toEqual([]));
    await waitFor(() => expect(timeline.result.current.isLoading).toBe(false));
    await waitFor(() => expect(timeline.result.current.history.status).toBe(isRepaired ? 'complete' : 'failed'));
    expect(queries).toEqual(['AccountsRegistries']);
    expect(documents.sort()).toEqual(isRepaired ? ['a0', 'b0'] : []);
    expect(timeline.result.current.areTotalsMissing).toBe(!isRepaired);
    timeline.unmount();
  }, 20_000);

  it('what was created here offline does not make the list known', async () => {
    await openNewDevice();
    await goOffline();
    const accounts = renderHook(useAccountsListModel, { wrapper: wrapper('/accounts') });
    await waitFor(() => expect(accounts.result.current.status).toBe('missing'));
    await act(async () => {
      await getRepositories().accounts.set({ name: 'Nova', initialBalance: 0, includeInTotal: true, archived: false, bankId: '' } as any);
    });
    await waitFor(() => expect(accounts.result.current.accounts).toHaveLength(1));
    expect(accounts.result.current.status).toBe('missing');
    await goOnline();
    await waitFor(() => expect(accounts.result.current.status).toBe('known'), { timeout: 5000 });
    await waitFor(() => expect(accounts.result.current.accounts).toHaveLength(3));
    accounts.unmount();
  }, 20_000);

  it('a new account confirmed by the server shows zero, and still does when opened again offline', async () => {
    fake.server.clear();
    await openNewDevice();
    const open = async () => {
      const home = renderHook(useHomeModel, { wrapper: wrapper() });
      await waitFor(() => expect(home.result.current.invoicesStatus).toBe('known'));
      expect(home.result.current).toMatchObject({ accountsStatus: 'known', cardsStatus: 'known', totalInvoices: 0, accounts: [] });
      home.unmount();
    };
    await open();
    await goOffline();
    await reopen();
    await open();
  }, 20_000);

  it('asks again for the invoice of a card that is not on this device when the internet is back', async () => {
    await openNewDevice();
    await waitUntilReady('accounts', 'creditCards');
    await goOffline();
    const home = renderHook(useHomeModel, { wrapper: wrapper() });
    await waitFor(() => expect(home.result.current.invoicesStatus).toBe('missing'));
    expect(home.result.current.creditCards).toMatchObject([{ id: 'c', invoice: null, isInvoiceMissing: true }]);
    await goOnline();
    await waitFor(() => expect(home.result.current.totalInvoices).toBe(2), { timeout: 5000 });
    home.unmount();
  }, 20_000);
});
