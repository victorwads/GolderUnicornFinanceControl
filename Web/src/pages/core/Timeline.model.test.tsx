import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountsRegistry, RegistryType } from '@models';
import FinancialMonthPeriod from '@utils/FinancialMonthPeriod';
import { FakePeriodRepository } from '../../data/service/testing/fakePeriodData';
import TimelineService from '../../data/service/TimelineService';
import { useTimelineModel } from './Timeline.model';

const { repositories, services } = vi.hoisted(() => ({ repositories: {} as any, services: {} as any }));
vi.mock('@repositories', () => ({ default: () => repositories, waitUntilReady: async () => undefined, waitUntilLocal: async () => undefined }));
vi.mock('@services', async () => ({
  ...(await import('../../data/service/transactionSummary')),
  getServices: () => services, sumBalances: () => 0, getBalanceStatus: () => 'current',
}));

process.env.TZ = 'America/Sao_Paulo';

let search = '';
function Location() {
  search = useLocation().search;
  return null;
}
const wrapper = (path: string) => ({ children }: { children: ReactNode }) => (
  <MemoryRouter initialEntries={[path]}><Location />{children}</MemoryRouter>
);
const entry = (id: string, date?: Date) => new AccountsRegistry(id, RegistryType.ACCOUNT, 'a', 10, id, date as Date, true);

let entries: FakePeriodRepository<AccountsRegistry>;

describe('timeline model in America/Sao_Paulo', () => {
  beforeEach(() => {
    (globalThis as any).CurrentLangInfo = { short: 'pt-BR' };
    const items = [
      entry('before', new Date(2026, 1, 28, 23, 59)), entry('first', new Date(2026, 2, 1)),
      entry('last', new Date(2026, 2, 31, 23, 59)), entry('after', new Date(2026, 3, 1)), entry('undated'),
    ];
    const listen = () => () => undefined;
    const account = { id: 'a', name: 'Conta', bank: {} };
    repositories.accounts = { getCacheWithBank: () => [account], getLocalById: () => account, addUpdatedEventListenner: listen };
    repositories.categories = { getCache: () => [], getLocalById: () => undefined, addUpdatedEventListenner: listen };
    entries = repositories.accountTransactions = Object.assign(new FakePeriodRepository(items, ({ date }) => date), { addUpdatedEventListenner: listen });
    repositories.creditCards = { getLocalById: () => undefined, addUpdatedEventListenner: listen };
    repositories.creditCardsInvoices = Object.assign(new FakePeriodRepository([], () => undefined), { addUpdatedEventListenner: listen });
    services.timeline = new TimelineService(repositories, new FinancialMonthPeriod(1));
    services.balance = { watch: () => () => undefined, prepareLocal: () => undefined };
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
  });
  async function open(path: string) {
    const { result } = renderHook(useTimelineModel, { wrapper: wrapper(path) });
    await waitFor(() => expect(result.current.timelineData).not.toBeNull());
    const ids = () => Object.values(result.current.timelineData!).flat().map(({ id }) => id);
    return { result, ids };
  }

  it('groups entries without a date instead of breaking', async () => {
    const { result, ids } = await open('/timeline?timeMode=last-records&limit=10');
    expect(ids()).toHaveLength(5);
    expect(result.current.timelineData!['Sem data']).toMatchObject([{ id: 'undated', date: '' }]);
  });

  it('filters whole local days, first and last included', async () => {
    const { result, ids } = await open('/timeline?timeMode=range&since=2026-03-01&until=2026-03-31');
    expect(ids()).toEqual(['last', 'first']);
    expect(result.current.filterSince).toEqual(new Date(2026, 2, 1));
    act(() => result.current.setFilterUntil(new Date(2026, 2, 30, 22)));
    act(() => result.current.applyFilters());
    expect(new URLSearchParams(search).get('since')).toBe('2026-03-01');
    expect(new URLSearchParams(search).get('until')).toBe('2026-03-30');
  });

  it('searches only this device until asked to use the server, which can be cancelled', async () => {
    const { result } = await open('/timeline?monthKey=2026-03');
    const walkLocal = vi.spyOn(entries, 'walkLocal').mockImplementation(async (_, visit) => {
      await visit([entries.items[1]]);
      return { complete: false, confirmed: false };
    });
    let finish = () => {};
    const walk = vi.spyOn(entries, 'walk').mockImplementation(async (options, visit) => {
      await visit([entries.items[1]]);
      await new Promise<void>((resolve) => { finish = resolve; options.signal!.addEventListener('abort', () => resolve()); });
      if (options.signal!.aborted) return { complete: false, confirmed: false };
      await visit([entries.items[0]]);
      return { complete: true, confirmed: true };
    });
    const ids = () => Object.values(result.current.timelineData!).flat().map(({ id }) => id);

    act(() => result.current.setSearchText('f'));
    act(() => result.current.setSearchText('before'));
    await waitFor(() => expect(result.current.history.status).toBe('partial'));
    expect(walkLocal).toHaveBeenCalledTimes(1);
    expect(walk).not.toHaveBeenCalled();

    act(() => result.current.searchHistory());
    await waitFor(() => expect(result.current.history).toEqual({ status: 'searching', progress: 'março de 2026' }));
    act(() => result.current.cancelHistorySearch());
    await waitFor(() => expect(result.current.history.status).toBe('partial'));

    act(() => result.current.searchHistory());
    await waitFor(() => expect(walk).toHaveBeenCalledTimes(2));
    await act(async () => finish());
    await waitFor(() => expect(result.current.history.status).toBe('complete'));
    expect(ids()).toEqual(['before']);
  });

  it('brings the month and takes the notice away when the internet is back, even if the first attempt fails', async () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    const missing = { complete: false, confirmed: false };
    const load = vi.spyOn(entries, 'loadPeriod').mockResolvedValue(missing);
    const { result, unmount } = renderHook(useTimelineModel, { wrapper: wrapper('/timeline?monthKey=2026-03') });
    await waitFor(() => expect(result.current.history.status).toBe('offline'));
    expect(load).toHaveBeenCalledTimes(1);

    vi.useFakeTimers();
    try {
      Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
      await act(async () => { window.dispatchEvent(new Event('online')); await vi.advanceTimersByTimeAsync(10); });
      expect(load).toHaveBeenCalledTimes(2);
      expect(result.current.history.status).toBe('failed');

      load.mockRestore();
      await act(() => vi.advanceTimersByTimeAsync(6000));
      expect(result.current.history.status).toBe('complete');
      expect(Object.values(result.current.timelineData!).flat().map(({ id }) => id)).toEqual(['last', 'first']);
      const again = vi.spyOn(entries, 'loadPeriod');
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(again).not.toHaveBeenCalled();
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('says when it could not read, and tries again', async () => {
    const load = vi.spyOn(entries, 'loadPeriod').mockRejectedValueOnce(new Error('unavailable'));
    const { result } = renderHook(useTimelineModel, { wrapper: wrapper('/timeline?monthKey=2026-03') });
    await waitFor(() => expect(result.current.history.status).toBe('failed'));
    expect(result.current.isLoading).toBe(false);
    act(() => result.current.searchHistory());
    await waitFor(() => expect(result.current.history.status).toBe('complete'));
    expect(load).toHaveBeenCalledTimes(2);
    expect(Object.values(result.current.timelineData!).flat().map(({ id }) => id)).toEqual(['last', 'first']);
  });
});
