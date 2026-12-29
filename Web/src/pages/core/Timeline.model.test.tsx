import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountsRegistry, RegistryType } from '@models';
import FinancialMonthPeriod from '@utils/FinancialMonthPeriod';
import TimelineService from '../../data/service/TimelineService';
import { useTimelineModel } from './Timeline.model';

const { repositories, services } = vi.hoisted(() => ({ repositories: {} as any, services: {} as any }));
vi.mock('@repositories', () => ({ default: () => repositories, waitUntilReady: async () => undefined }));
vi.mock('@services', () => ({ getServices: () => services }));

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
    repositories.accountTransactions = { getCache: () => items, firstRegistryDate: items[0].date, addUpdatedEventListenner: listen };
    repositories.creditCards = { getLocalById: () => undefined, addUpdatedEventListenner: listen };
    repositories.creditCardsInvoices = { getCache: () => [], addUpdatedEventListenner: listen };
    services.timeline = new TimelineService(repositories, new FinancialMonthPeriod(1));
    services.balance = { getBalance: () => 0 };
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
});
