import { describe, expect, it } from 'vitest';
import { AccountsRegistry, CreditCardInvoice, RegistryType } from '@models';
import TimelineService from './TimelineService';

const entry = (id: string, date?: Date) => (
  new AccountsRegistry(id, RegistryType.ACCOUNT, 'a', 10, id, date as Date, true)
);

function setup(registries: AccountsRegistry[], invoices: CreditCardInvoice[] = []) {
  return new TimelineService({
    accounts: { getLocalById: () => ({ name: 'Conta' }) },
    categories: { getLocalById: () => undefined },
    creditCards: { getLocalById: () => undefined },
    creditCardsInvoices: { getCache: () => invoices },
    accountTransactions: { getCache: () => registries, firstRegistryDate: new Date(2026, 0, 1) },
  } as any);
}
const ids = (items: { registry: { id: string } }[]) => items.map(({ registry }) => registry.id);

describe('TimelineService with incomplete old records', () => {
  const registries = [entry('none'), entry('old', new Date(2026, 0, 1)), entry('invalid', new Date(NaN)), entry('new', new Date(2026, 0, 9))];

  it('lists undated entries last instead of throwing', () => {
    expect(ids(setup(registries).getAccountItems())).toEqual(['new', 'old', 'none', 'invalid']);
  });

  it('leaves undated entries out of period filters', () => {
    const period = { start: new Date(2026, 0, 1), end: new Date(2026, 0, 31) };
    expect(ids(setup(registries).getAccountItems({ period }))).toEqual(['new', 'old']);
  });

  it('skips unpaid invoices and shows a paid purchase invoice as an expense', () => {
    const unpaid = new CreditCardInvoice('u', 'c', new Date(2026, 0, 1), 2026, 1, 30);
    const paid = new CreditCardInvoice('p', 'c', new Date(2026, 0, 1), 2026, 1, 30, new Date(2026, 0, 5), 'a', 30);
    const items = setup([], [unpaid, paid]).getAccountItems();
    expect(ids(items)).toEqual(['invoicep']);
    expect(items[0].registry.value).toBe(-30);
  });
});
