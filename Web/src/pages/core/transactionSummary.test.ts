import { describe, expect, it } from 'vitest';
import { AccountsRegistry, RegistryType, TransferTransaction, type RegistryWithDetails } from '@models';
import { summarizeTransactions } from './transactionSummary';

const date = new Date(2026, 2, 1);
const wrap = (items: AccountsRegistry[]) => items.map((registry) => ({ registry, sourceName: '' }) as RegistryWithDetails);
const entry = (accountId: string, value: number, type = RegistryType.ACCOUNT) => new AccountsRegistry('', type, accountId, value, '', date, true);
/** Imported transfers have no link between their sides. */
function imported(accountId: string, value: number) {
  const item = entry(accountId, value);
  item.type = RegistryType.TRANSFER;
  return item;
}
const linked = new TransferTransaction('', { transferId: 't', sourceAccountId: 'a', targetAccountId: 'b' }, 'a', date, '', 100).toTuple();
const items = [entry('a', 30), entry('a', -20), ...linked];
const of = (accounts: string[], list: AccountsRegistry[] = items) => (
  summarizeTransactions(wrap(list.filter((item) => accounts.includes(item.accountId))), (id) => accounts.includes(id), accounts.length === 1)
);

describe('summarizeTransactions', () => {
  it('ignores transfers between displayed accounts', () => {
    expect(of(['a', 'b'])).toEqual({ income: 30, expense: 20 });
  });

  it('counts a transfer that leaves or enters the displayed accounts', () => {
    expect(of(['a'])).toEqual({ income: 30, expense: 120 });
    expect(of(['b'])).toEqual({ income: 100, expense: 0 });
    expect(of(['b', 'c'])).toEqual({ income: 100, expense: 0 });
  });

  it('pairs imported transfers by day and amount', () => {
    const list = [imported('a', -50), imported('b', 50), imported('a', -7)];
    expect(of(['a', 'b'], list)).toEqual({ income: 0, expense: 7 });
    expect(of(['a'], list)).toEqual({ income: 0, expense: 57 });
  });

  it('does not accumulate floating point errors', () => {
    expect(of(['a'], Array.from({ length: 10 }, () => entry('a', 0.1))).income).toBe(1);
  });
});
