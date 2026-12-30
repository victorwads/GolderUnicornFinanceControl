import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountsRegistry, RegistryType } from '@models';
import { useAccountTransactionModel } from './AddAccountTransaction.model';

const { repositories } = vi.hoisted(() => ({ repositories: {} as any }));
vi.mock('@repositories', () => ({ default: () => repositories, waitUntilReady: async () => undefined }));

process.env.TZ = 'America/Sao_Paulo';

function wrapper(path: string, pattern = path) {
  return ({ children }: { children: ReactNode }) => (
    <MemoryRouter initialEntries={[path]}><Routes>
      <Route path={pattern} element={children} />
      <Route path="*" element={null} />
    </Routes></MemoryRouter>
  );
}

describe('account transaction dates in America/Sao_Paulo', () => {
  const original = new Date(2026, 2, 1, 14, 35);
  const registry = new AccountsRegistry('t1', RegistryType.ACCOUNT, 'acc', -10, 'Mercado', original, true);
  const set = vi.fn(async (_: AccountsRegistry) => undefined);

  beforeEach(() => {
    set.mockClear();
    window.alert = vi.fn();
    repositories.accounts = { getCacheWithBank: () => [{ id: 'acc', name: 'Conta', bank: {} }] };
    repositories.categories = { getCache: () => [] };
    repositories.accountTransactions = { loadById: async (id: string) => id === 't1' ? registry : undefined, set };
  });

  const form = { account: 'acc', amount: 10, description: 'Mercado', date: '2026-03-01', category: '', tags: [], notes: '', isPaid: true };
  async function edit(date: string) {
    const { result } = renderHook(useAccountTransactionModel, { wrapper: wrapper('/entry/t1', '/entry/:id') });
    await waitFor(() => expect(result.current.watch('description')).toBe('Mercado'));
    expect(result.current.watch('date')).toBe('2026-03-01');
    await act(async () => result.current.onSubmit({ ...form, date }));
  }

  it('saves a new entry on the chosen local day', async () => {
    const { result } = renderHook(useAccountTransactionModel, { wrapper: wrapper('/create') });
    await act(async () => result.current.onSubmit(form));
    expect(set.mock.calls[0][0].date).toEqual(new Date(2026, 2, 1));
  });

  it('saves once when the button is clicked twice', async () => {
    const { result } = renderHook(useAccountTransactionModel, { wrapper: wrapper('/create') });
    await act(async () => { await Promise.all([result.current.onSubmit(form), result.current.onSubmit(form)]); });
    expect(set).toHaveBeenCalledTimes(1);
  });

  it.each(['expense', 'income'])('refuses an %s of zero', async (direction) => {
    const { result } = renderHook(useAccountTransactionModel, { wrapper: wrapper('/create') });
    act(() => result.current.setIsIncome(direction === 'income'));
    await act(async () => result.current.onSubmit({ ...form, amount: 0 }));
    expect(set).not.toHaveBeenCalled();
    expect(window.alert).toHaveBeenCalledWith(Lang.commons.fillAllFields);
  });

  it('turns a saved expense into an income', async () => {
    const { result } = renderHook(useAccountTransactionModel, { wrapper: wrapper('/entry/t1', '/entry/:id') });
    await waitFor(() => expect(result.current.watch('description')).toBe('Mercado'));
    expect(result.current.isIncome).toBe(false);
    act(() => result.current.setIsIncome(true));
    await act(async () => result.current.onSubmit(form));
    expect(set.mock.calls[0][0].value).toBe(10);
  });

  it.each([['other', 'other'], ['other,acc', 'acc'], ['', 'acc']])(
    'starts a new entry on the account of a timeline filtered by "%s"', async (filter, expected) => {
      repositories.accounts = { getCacheWithBank: () => ['acc', 'other'].map((id) => ({ id, name: id, bank: {} })) };
      const { result } = renderHook(useAccountTransactionModel, { wrapper: wrapper(`/create?account=${filter}`, '/create') });
      await waitFor(() => expect(result.current.watch('account')).toBe(expected));
    });

  it('keeps date and time when the day is not edited', async () => {
    await edit('2026-03-01');
    expect(set.mock.calls[0][0].date).toEqual(original);
  });

  it('uses the new day when edited and refuses an empty date', async () => {
    await edit('2026-03-02');
    expect(set.mock.calls[0][0].date).toEqual(new Date(2026, 2, 2));
    set.mockClear();
    await edit('');
    expect(set).not.toHaveBeenCalled();
  });
});
