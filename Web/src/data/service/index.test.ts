import { describe, expect, it } from 'vitest';
import { AccountsRegistry, RegistryType } from '@models';
import { clearServices, resetServices } from '.';

describe('resetServices', () => {
  it('recomputes balances when a repository notifies a change', () => {
    const listeners: Record<string, () => void> = {};
    const repo = (name: string, items: any[], extra = {}) => ({
      getCache: () => items.filter((item) => !item._deletedAt), getLocalById: (id: string) => items.find((item) => item.id === id),
      addUpdatedEventListenner: (listener: () => void) => { listeners[name] = listener; return () => { delete listeners[name]; }; },
      ...extra,
    });
    const entry = new AccountsRegistry('t', RegistryType.ACCOUNT, 'a', 10, '', new Date(2026, 0, 5), true);
    const account = { id: 'a', name: 'a', initialBalance: 1, includeInTotal: true };
    const { balance } = resetServices('uid', {
      accounts: repo('accounts', [account]), categories: repo('categories', []), creditCards: repo('creditCards', []),
      creditCardsInvoices: repo('creditCardsInvoices', []),
      accountTransactions: repo('accountTransactions', [entry], { firstRegistryDate: entry.date }),
    } as any);
    const total = () => balance.getTotalBalance(new Date(2026, 0, 31));

    expect(total()).toBe(11);
    entry.value = 20;
    listeners.accountTransactions();
    expect(total()).toBe(21);
    entry._deletedAt = new Date();
    listeners.accountTransactions();
    expect(total()).toBe(1);
    account.initialBalance = 5;
    listeners.accounts();
    expect(total()).toBe(5);

    clearServices();
    expect(Object.keys(listeners)).toEqual([]);
  });
});
