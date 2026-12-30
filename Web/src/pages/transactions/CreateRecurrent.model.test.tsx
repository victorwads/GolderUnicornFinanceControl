import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RecurrentTransaction, RegistryType } from '@models';
import { useCreateRecurrentModel } from './CreateRecurrent.model';
import { useRecurrentsListModel } from './RecurrentsList.model';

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

const card = (value: number) => new RecurrentTransaction(
  'r1', { isCreditCard: true, cardId: 'card', recurrentId: 'rec', recurrentType: 'monthly', recurrentDay: 31 },
  value, 'Netflix', new Date(2026, 2, 1, 14), 'cat', 'nota', ['tv'],
);
const account = (value: number) => new RecurrentTransaction(
  'r1', { isCreditCard: false, accountId: 'acc', recurrentId: 'rec', recurrentType: 'monthly', recurrentDay: 5 }, value, 'Salário',
);
const form = {
  type: 'account' as const, accountOrCard: 'acc', recurrenceDay: 10, amount: 50, description: ' Aluguel ', category: 'cat', tags: ['casa'], notes: '',
};

describe('recurrent form', () => {
  let saved: RecurrentTransaction[] = [];
  const set = vi.fn(async (_: RecurrentTransaction) => undefined);
  const lastSaved = () => set.mock.calls[0][0];

  beforeEach(() => {
    saved = [];
    set.mockClear();
    window.alert = vi.fn();
    (globalThis as any).CurrentLangInfo = { short: 'pt-BR' };
    const listen = () => () => undefined;
    const byId = (items: { id: string }[]) => (id: string) => items.find((item) => item.id === id);
    const accounts = [{ id: 'acc', name: 'Conta real', bank: {} }];
    const cards = [{ id: 'card', name: 'Cartão real', bank: {} }];
    repositories.accounts = { getCacheWithBank: () => accounts, getLocalById: byId(accounts), addUpdatedEventListenner: listen };
    repositories.creditCards = { getCacheWithBank: () => cards, getLocalById: byId(cards), addUpdatedEventListenner: listen };
    repositories.categories = { getCache: () => [], getLocalById: () => undefined, addUpdatedEventListenner: listen };
    repositories.recurrentTransactions = {
      getCache: () => saved, getLocalById: (id: string) => byId(saved)(id), set, addUpdatedEventListenner: listen,
    };
  });

  async function open(path = '/recurrents/create') {
    const { result } = renderHook(useCreateRecurrentModel, { wrapper: wrapper(path, path.endsWith('create') ? path : '/recurrents/:id') });
    await waitFor(() => expect(result.current?.accounts).toHaveLength(1));
    return result;
  }

  it('loads real accounts and cards and follows the selected type', async () => {
    const result = await open();
    expect(result.current.accounts[0]).toMatchObject({ value: 'acc', label: 'Conta real' });
    expect(result.current.cards[0]).toMatchObject({ value: 'card', label: 'Cartão real' });
    expect(result.current.watch('accountOrCard')).toBe('acc');
    act(() => result.current.setValue('type', 'creditcard'));
    await waitFor(() => expect(result.current.watch('accountOrCard')).toBe('card'));
  });

  it('saves an account expense', async () => {
    const result = await open();
    await act(async () => result.current.onSubmit(form));
    expect(lastSaved()).toMatchObject({
      id: '', type: RegistryType.ACCOUNT_RECURRENT, value: -50, description: 'Aluguel', categoryId: 'cat', tags: ['casa'],
      recurrentMetadata: { isCreditCard: false, accountId: 'acc', recurrentDay: 10, recurrentType: 'monthly' },
    });
    expect(lastSaved().recurrentMetadata.recurrentId).toBeTruthy();
  });

  it('saves a card purchase as positive', async () => {
    const result = await open();
    await act(async () => result.current.onSubmit({ ...form, type: 'creditcard', accountOrCard: 'card' }));
    expect(lastSaved()).toMatchObject({ type: RegistryType.CREDIT_RECURRENT, value: 50, recurrentMetadata: { isCreditCard: true, cardId: 'card' } });
  });

  it.each([['card purchase', card(39.9), 45], ['card refund', card(-39.9), -45], ['account income', account(100), 45], ['account expense', account(-100), -45]])(
    'edits the saved record keeping its direction: %s', async (_, record, value) => {
      saved = [record];
      const result = await open('/recurrents/r1');
      await waitFor(() => expect(result.current.watch('description')).toBe(record.description));
      expect(result.current.watch('amount')).toBe(Math.abs(record.value));
      const values = {
        type: result.current.watch('type'), accountOrCard: result.current.watch('accountOrCard'), recurrenceDay: result.current.watch('recurrenceDay'),
        description: 'Novo', category: 'cat', tags: [], notes: '', amount: 45,
      };
      await act(async () => result.current.onSubmit(values));
      expect(lastSaved()).toMatchObject({ id: 'r1', value, date: record.date, recurrentMetadata: record.recurrentMetadata });
    });

  it('saves a recurring income on an account, and only an expense once it is on a card', async () => {
    const result = await open();
    act(() => result.current.setDirection('income'));
    await act(async () => result.current.onSubmit(form));
    expect(lastSaved()).toMatchObject({ value: 50, type: RegistryType.ACCOUNT_RECURRENT });

    set.mockClear();
    const onCard = await open();
    act(() => onCard.current.setDirection('income'));
    act(() => onCard.current.setValue('type', 'creditcard'));
    expect(onCard.current).toMatchObject({ direction: 'expense', canChooseDirection: false });
    await act(async () => onCard.current.onSubmit({ ...form, type: 'creditcard', accountOrCard: 'card' }));
    // A card purchase is stored as positive
    expect(lastSaved()).toMatchObject({ value: 50, type: RegistryType.CREDIT_RECURRENT });
  });

  it('turns a saved account expense into an income', async () => {
    saved = [account(-100)];
    const result = await open('/recurrents/r1');
    await waitFor(() => expect(result.current.direction).toBe('expense'));
    act(() => result.current.setDirection('income'));
    await act(async () => result.current.onSubmit({ ...form, amount: 100 }));
    expect(lastSaved()).toMatchObject({ id: 'r1', value: 100 });
  });

  it('starts on the account the timeline is filtered by, and names a missing category', async () => {
    repositories.accounts.getCacheWithBank = () => [{ id: 'first', name: 'Primeira', bank: {} }, { id: 'acc', name: 'Conta real', bank: {} }];
    const { result } = renderHook(useCreateRecurrentModel, { wrapper: wrapper('/recurrents/create?account=acc', '/recurrents/create') });
    await waitFor(() => expect(result.current.watch('accountOrCard')).toBe('acc'));

    saved = [account(100)];
    const list = renderHook(useRecurrentsListModel, { wrapper: wrapper('/recurrents') }).result;
    await waitFor(() => expect(list.current.recurrents).toHaveLength(1));
    expect(list.current.recurrents[0].category).toBe(Lang.recurrentList.noCategory);
  });

  it('refuses invalid forms', async () => {
    const result = await open();
    const invalid = [{ amount: 0 }, { description: ' ' }, { accountOrCard: 'card' }, { recurrenceDay: 0 }, { recurrenceDay: 29 }, { recurrenceDay: NaN }];
    for (const change of invalid) await act(async () => result.current.onSubmit({ ...form, ...change }));
    expect(set).not.toHaveBeenCalled();
  });

  it('does not save over a record that does not exist', async () => {
    const { result } = renderHook(useCreateRecurrentModel, { wrapper: wrapper('/recurrents/gone', '/recurrents/:id') });
    await act(async () => result.current.onSubmit(form));
    expect(set).not.toHaveBeenCalled();
  });

  it.each([['card purchase', card(10), 'expense'], ['card refund', card(-10), 'income'], ['account expense', account(-10), 'expense'], ['account income', account(10), 'income']])(
    'lists the direction of a %s', async (_, record, type) => {
      saved = [record];
      const { result } = renderHook(useRecurrentsListModel, { wrapper: wrapper('/recurrents') });
      await waitFor(() => expect(result.current.recurrents).toHaveLength(1));
      expect(result.current.recurrents[0]).toMatchObject({ type, account: record.recurrentMetadata.isCreditCard ? 'Cartão real' : 'Conta real' });
    });
});
