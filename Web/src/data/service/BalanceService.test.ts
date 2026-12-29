import { describe, expect, it } from 'vitest';
import { Account, AccountsRegistry, CreditCardInvoice, InvoiceTransaction, RegistryType, TransferTransaction } from '@models';
import FinancialMonthPeriod from '@utils/FinancialMonthPeriod';
import { BalanceService } from './BalanceService';
import TimelineService from './TimelineService';

function entry(accountId: string, value: number, date: Date, paid = true) {
  return new AccountsRegistry(`${accountId}-${date?.getTime()}`, RegistryType.ACCOUNT, accountId, value, '', date, paid);
}

function setup({ registries = [], invoices = [], accounts = { a: 0 }, period = new FinancialMonthPeriod(1) }: {
  registries?: AccountsRegistry[]; invoices?: CreditCardInvoice[];
  accounts?: Record<string, number>; period?: FinancialMonthPeriod;
}) {
  const accountModels = Object.entries(accounts).map(([id, initialBalance]) => (
    { id, name: id, initialBalance, includeInTotal: true, archived: false } as Account
  ));
  const byId = (id?: string) => accountModels.find((account) => account.id === id);
  const accountsRepository = { getCache: () => accountModels, getLocalById: byId };
  const repositories = {
    accounts: accountsRepository,
    categories: { getLocalById: () => undefined },
    creditCards: { getLocalById: () => undefined },
    creditCardsInvoices: { getCache: () => invoices },
    accountTransactions: {
      getCache: () => registries,
      get firstRegistryDate() {
        return registries.reduce((first, { date }) => (date < first ? date : first), new Date());
      },
    },
  } as any;
  const timeline = new TimelineService(repositories, period);
  return { accounts: accountModels, registries, invoices, period, balance: new BalanceService(accountsRepository as any, timeline, period) };
}

describe('BalanceService', () => {
  it('counts the month that contains the first registry', () => {
    const { balance } = setup({ accounts: { a: 100 }, registries: [
      entry('a', 50, new Date(2026, 0, 15)),
      entry('a', -20, new Date(2026, 0, 20)),
      entry('a', 5, new Date(2026, 1, 1)),
    ] });
    expect(balance.getBalance('a', new Date(2025, 11, 31))).toBe(100);
    expect(balance.getBalance('a', new Date(2026, 0, 31))).toBe(130);
    expect(balance.getBalance('a', new Date(2026, 1, 28))).toBe(135);
    expect(balance.getBalance([], new Date(2026, 1, 28))).toBe(135);
  });

  it('counts a first registry dated at the start of the month and ignores unpaid ones', () => {
    const { balance } = setup({ registries: [
      entry('a', 50, new Date(2026, 0, 1)),
      entry('a', 999, new Date(2026, 0, 2), false),
    ] });
    expect(balance.getBalance('a', new Date(2026, 0, 31))).toBe(50);
  });

  it('returns only initial balances when there are no registries', () => {
    const { balance } = setup({ accounts: { a: 100, b: 20 } });
    expect(balance.getBalance([], new Date())).toBe(120);
    expect(balance.getTotalBalance(new Date(2020, 0, 1))).toBe(120);
  });

  it('sums accounts that start in different months', () => {
    const { balance } = setup({ accounts: { a: 0, b: 10 }, registries: [
      entry('a', 50, new Date(2025, 10, 15)),
      entry('b', 7, new Date(2026, 0, 15)),
    ] });
    expect(balance.getBalance('b', new Date(2025, 11, 1))).toBe(10);
    expect(balance.getBalance('b', new Date(2026, 0, 31))).toBe(17);
    expect(balance.getBalance(['a', 'b'], new Date(2026, 0, 31))).toBe(67);
  });

  it.each(['start', 'next'] as const)('respects a financial month starting on day 10 (%s)', (mode) => {
    const { balance } = setup({ period: new FinancialMonthPeriod(10, mode), registries: [
      entry('a', 50, new Date(2026, 2, 5)),
      entry('a', 7, new Date(2026, 2, 10)),
    ] });
    expect(balance.getBalance('a', new Date(2026, 1, 9))).toBe(0);
    expect(balance.getBalance('a', new Date(2026, 2, 9))).toBe(50);
    expect(balance.getBalance('a', new Date(2026, 2, 10))).toBe(57);
  });

  it.each(['start', 'next'] as const)('invalidates from the financial month of the date (%s)', (mode) => {
    const { balance, registries } = setup({ period: new FinancialMonthPeriod(10, mode), registries: [
      entry('a', 50, new Date(2026, 0, 15)),
    ] });
    expect(balance.getBalance('a', new Date(2026, 2, 9))).toBe(50);
    registries.push(entry('a', 7, new Date(2026, 2, 5)));
    balance.invalidateFrom(new Date(2026, 2, 5));
    expect(balance.getBalance('a', new Date(2026, 2, 9))).toBe(57);
  });

  it('counts a paid invoice older than the first account registry', () => {
    const invoice = new CreditCardInvoice('i', 'card', new Date(2025, 10, 1), 2025, 11, 30, new Date(2025, 10, 10), 'a', 30);
    const { balance } = setup({ invoices: [invoice], registries: [entry('a', 50, new Date(2026, 0, 15))] });
    expect(balance.getBalance('a', new Date(2025, 10, 30))).toBe(-30);
    expect(balance.getBalance('a', new Date(2026, 0, 31))).toBe(20);
  });

  it('answers for invalid dates, undated entries and very old records', () => {
    const { balance } = setup({ accounts: { a: 1 }, registries: [
      entry('a', 50, new Date(2026, 0, 15)), entry('a', 7, new Date(NaN)), entry('a', 3, new Date(1000, 0, 1)),
    ] });
    expect(balance.getBalance('a', new Date(NaN))).toBe(1);
    expect(balance.getBalance('a', new Date(2026, 0, 31))).toBe(54);
  });

  it('ignores imported invoices whose empty payment date became 1970-01-01', () => {
    const invoice = new CreditCardInvoice('i', 'card', new Date(2026, 0, 1), 2026, 1, 30, new Date(null as any), 'a', null as any);
    expect(setup({ invoices: [invoice] }).balance.getBalance('a')).toBe(0);
  });

  it('does not accumulate floating point errors', () => {
    const registries = Array.from({ length: 1000 }, (_, index) => entry('a', 0.1, new Date(2026, index % 12, 5)));
    expect(setup({ registries }).balance.getBalance('a', new Date(2026, 11, 31))).toBe(100);
  });

  it('follows a financial month setting changed at runtime', () => {
    const { balance, period } = setup({ registries: [entry('a', 50, new Date(2026, 2, 5))] });
    expect(balance.getBalance('a', new Date(2026, 1, 20))).toBe(0);
    period.setConfig({ cutOffDay: 10 });
    expect(balance.getBalance('a', new Date(2026, 1, 20))).toBe(50);
  });
});

describe('BalanceService compared with the direct sum of generated data', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const cases = [1, 15, 28].flatMap((day) => (['start', 'next'] as const).map((mode) => [day, mode] as const));

  function random(seed: number) {
    return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  }

  it.each(cases)('cut-off day %i (%s)', (day, mode) => {
    const next = random(day * 7 + mode.length);
    const pick = (max: number) => Math.floor(next() * max);
    const names = ['a', 'b', 'c', 'd'];
    const start = new Date(2023, 10, 1).getTime();
    const randomDate = () => new Date(start + pick(800 * 24 * 60) * 60 * 1000);
    const cents = () => (pick(200000) - 100000) / 100;

    const registries: AccountsRegistry[] = Array.from({ length: 600 }, (_, index) => {
      const item = entry(names[pick(4)], cents(), randomDate(), next() > 0.2);
      item.id = String(index);
      return item;
    });
    for (let index = 0; index < 40; index++) {
      const [sourceAccountId, targetAccountId] = index % 2 ? ['a', 'b'] : ['c', 'a'];
      registries.push(...new TransferTransaction(
        '', { transferId: String(index), sourceAccountId, targetAccountId }, sourceAccountId, randomDate(), '', Math.abs(cents())
      ).toTuple());
    }
    // Cut-off day, the day before it, and the turn of the year
    [new Date(2024, 0, day), new Date(new Date(2024, 0, day).getTime() - 1), new Date(2024, 11, 31, 23, 59, 59, 999), new Date(2025, 0, 1)]
      .forEach((date) => registries.push(entry('a', 1.11, date)));
    registries.push(entry('a', 5, undefined as unknown as Date));
    const invoices = Array.from({ length: 30 }, (_, index) => {
      const paid = index % 4 !== 0;
      const date = index === 1 ? new Date(start - 90 * DAY) : randomDate();
      return new CreditCardInvoice(
        String(index), 'card', date, 2024, 1, Math.abs(cents()), paid ? date : undefined, paid ? names[pick(4)] : undefined, paid ? 1 : undefined
      );
    });

    const context = setup({ accounts: { a: 10.1, b: -20.2, c: 0, d: 7 }, registries, invoices, period: new FinancialMonthPeriod(day, mode) });
    context.accounts[2].includeInTotal = false;
    context.accounts[3].archived = true;

    const directSum = (ids: string[], date: Date, entryIds = ids) => {
      const { end } = context.period.getPeriodForDate(date);
      const paidInvoices = invoices.filter((item) => item.paid).map((item) => new InvoiceTransaction(item, { id: 'card', name: '' } as any));
      const entries = [...context.registries.filter((item) => item.paid), ...paidInvoices]
        .filter((item) => item.date <= end && entryIds.includes(item.accountId));
      return entries.reduce((sum, item) => sum + item.value, 0)
        + context.accounts.filter(({ id }) => ids.includes(id)).reduce((sum, item) => sum + item.initialBalance, 0);
    };
    const check = () => {
      for (let month = 6; month < 42; month++) {
        for (const date of [new Date(2023, month, day), new Date(2023, month, day - 1), new Date(2023, month, 20)]) {
          names.forEach((id) => expect(context.balance.getBalance(id, date)).toBeCloseTo(directSum([id], date), 2));
          expect(context.balance.getTotalBalance(date)).toBeCloseTo(directSum(['a', 'b', 'd'], date), 2);
          expect(context.balance.getBalance([], date)).toBeCloseTo(directSum(names, date, ['a', 'b', 'c']), 2);
        }
      }
    };
    check();

    // Edited month, account and value, deleted, and received from sync
    Object.assign(registries[0], { date: new Date(2023, 6, 1), paid: true });
    registries[1].accountId = registries[1].accountId === 'a' ? 'b' : 'a';
    registries[2].value += 123.45;
    registries.splice(3, 1);
    registries.push(entry('b', 77.7, new Date(2024, 5, 5)));
    context.balance.invalidateFrom(new Date(2025, 0, 1));
    check();
  });
});
