import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountsRegistry, RegistryType } from '@models';
import { clearServices, getServices, resetServices } from '.';
import { FakePeriodRepository, FakeSnapshotStore } from './testing/fakePeriodData';

const entry = (value: number, date: Date) => new AccountsRegistry('t', RegistryType.ACCOUNT, 'a', value, '', date, true);

describe('resetServices', () => {
  afterEach(() => { clearServices(); localStorage.clear(); });

  it('uses the financial month of the person, and follows it when it changes', async () => {
    const account = { id: 'a', name: 'a', initialBalance: 1 };
    const saveMonth = (day: number) => localStorage.setItem('guapp_financeDay', String(day));
    let sendMonth = () => {};
    const user = { getFinancialMonth: () => new Promise<void>((resolve) => { sendMonth = () => { saveMonth(10); resolve(); }; }) };
    const { balance, timeline } = resetServices('uid', {
      accounts: { getCache: () => [account], getLocalById: () => account, addUpdatedEventListenner: () => () => undefined },
      accountTransactions: new FakePeriodRepository([entry(10, new Date(2026, 0, 5)), entry(5, new Date(2026, 0, 15))], ({ date }) => date),
      creditCardsInvoices: new FakePeriodRepository([], () => undefined),
      user,
    } as any, new FakeSnapshotStore(getPeriod()));
    expect(getServices().balance).toBe(balance);

    // January 9th is still in the month that ends on the 9th
    const loading = balance.load(['a'], new Date(2026, 0, 9), new Date(2026, 5, 1));
    const done = vi.fn();
    loading.then(done);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(done).not.toHaveBeenCalled();
    sendMonth();
    expect((await loading).accounts.get('a')).toBe(11);

    saveMonth(1);
    expect((await balance.load(['a'], new Date(2026, 0, 9), new Date(2026, 5, 1))).accounts.get('a')).toBe(16);
    expect(timeline.period.getCutOffDay()).toBe(1);
  });
});

function getPeriod() {
  return { getMonthForDate: () => ({ key: '2000-01' }) } as any;
}
