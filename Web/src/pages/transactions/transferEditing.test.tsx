import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes, useLocation, useNavigationType } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountsRegistry, RegistryType, TransferTransaction } from '@models';
import { useAccountTransactionModel } from '@pages/accounts/AddAccountTransaction.model';
import { useCreateTransferModel } from './CreateTransfer.model';

const { repositories } = vi.hoisted(() => ({ repositories: {} as any }));
vi.mock('@repositories', () => ({ default: () => repositories, waitUntilReady: async () => undefined }));
vi.mock("@services", async () => {
  const { TransferService, isTransfer, withChanges } = await import("../../data/service/TransferService");
  return { isTransfer, withChanges, getServices: () => ({ transfers: new TransferService(repositories.accountTransactions) }) };
});

process.env.TZ = 'America/Sao_Paulo';

let pathname = '';
let search = '';
let navigationType = '';
function Location() {
  ({ pathname, search } = useLocation());
  navigationType = useNavigationType();
  return null;
}
function wrapper(path: string, pattern: string) {
  return ({ children }: { children: ReactNode }) => (
    <MemoryRouter initialEntries={[path]}>
      <Location />
      <Routes><Route path={pattern} element={children} /><Route path="*" element={null} /></Routes>
    </MemoryRouter>
  );
}

const base = '/timeline/entry';
const date = new Date(2026, 2, 1, 14, 35);
let saved: AccountsRegistry[] = [];
const set = vi.fn(async (_: AccountsRegistry) => undefined);
const saveAll = vi.fn(async (_: AccountsRegistry[]) => undefined);

beforeEach(() => {
  const legs = new TransferTransaction(
    '', { transferId: 'pair', sourceAccountId: 'a', targetAccountId: 'b' }, 'a', date, 'Pix', 100, ['casa'], 'nota'
  ).toTuple();
  legs.forEach((leg, index) => {
    leg.id = ['out', 'in'][index];
    leg._createdAt = new Date(2020, 0, 1);
  });
  // The sides may differ in what the form does not show
  legs[1].description = 'Pix recebido';
  saved = legs;
  set.mockClear();
  saveAll.mockClear();
  window.alert = vi.fn();
  repositories.accounts = { getCacheWithBank: () => ['a', 'b', 'c'].map((id) => ({ id, name: id, bank: {} })) };
  repositories.categories = { getCache: () => [] };
  repositories.accountTransactions = {
    loadById: async (id: string) => saved.find((item) => item.id === id),
    loadTransferLegs: async (leg: any) => saved.filter((item: any) => !item._deletedAt && item.transfer?.transferId === leg.transfer.transferId),
    set, saveAll,
  };
});

async function openTransfer(id = 'in') {
  const { result } = renderHook(useCreateTransferModel, { wrapper: wrapper(`${base}/transfer/${id}`, `${base}/transfer/:id`) });
  await waitFor(() => expect(result.current.watch('amount')).toBe(100));
  return result;
}
const form = { fromAccount: 'a', toAccount: 'b', amount: 100, date: '2026-03-01', tags: ['casa'], notes: 'nota' };

describe('editing a transfer', () => {
  it.each(['out', 'in'])('opens both sides from the %s side', async (id) => {
    const result = await openTransfer(id);
    expect(result.current.isEdit).toBe(true);
    expect(result.current.watch()).toEqual(form);
  });

  it('writes nothing when nothing changed', async () => {
    const result = await openTransfer();
    await act(async () => result.current.onSubmit({ ...form }));
    expect(saveAll).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
    expect(pathname).toBe('/timeline');
  });

  it('changes both sides in one batch and keeps everything else', async () => {
    const result = await openTransfer();
    await act(async () => result.current.onSubmit({ ...form, amount: 250, toAccount: 'c' }));
    expect(saveAll).toHaveBeenCalledTimes(1);
    const [source, target] = saveAll.mock.calls[0][0];
    const transfer = { transferId: 'pair', sourceAccountId: 'a', targetAccountId: 'c' };
    expect(source).toMatchObject({ id: 'out', accountId: 'a', value: -250, description: 'Pix', date, transfer, type: RegistryType.TRANSFER });
    expect(target).toMatchObject({ id: 'in', accountId: 'c', value: 250, description: 'Pix recebido', date, transfer, observation: 'nota' });
    expect(source._createdAt).toEqual(new Date(2020, 0, 1));
    expect(saved[0].value).toBe(-100);
  });

  it('swaps the source and the target', async () => {
    const result = await openTransfer();
    await act(async () => result.current.onSubmit({ ...form, fromAccount: 'b', toAccount: 'a' }));
    const transfer = { transferId: 'pair', sourceAccountId: 'b', targetAccountId: 'a' };
    expect(saveAll.mock.calls[0][0]).toMatchObject([
      { id: 'out', accountId: 'b', value: -100, transfer }, { id: 'in', accountId: 'a', value: 100, transfer },
    ]);
  });

  it('changes the day, tags and notes of both sides', async () => {
    const result = await openTransfer();
    await act(async () => result.current.onSubmit({ ...form, date: '2026-03-02', tags: [], notes: 'outra' }));
    saveAll.mock.calls[0][0].forEach((leg) => {
      expect(leg).toMatchObject({ date: new Date(2026, 2, 2), tags: [], observation: 'outra' });
      expect(leg.description).toMatch(/^Pix/);
    });
  });

  it.each(['out', 'in'])('takes the account form of the %s side to the transfer form', async (id) => {
    renderHook(useAccountTransactionModel, { wrapper: wrapper(`${base}/account/${id}?account=a&monthKey=2026-03`, `${base}/account/:id`) });
    await waitFor(() => expect(pathname).toBe(`${base}/transfer/${id}`));
    expect(search).toBe('?account=a&monthKey=2026-03');
    expect(navigationType).toBe('REPLACE');
  });
});

describe('new transfer', () => {
  it('refuses an empty date', async () => {
    const { result } = renderHook(useCreateTransferModel, { wrapper: wrapper('/create', '/create') });
    await act(async () => result.current.onSubmit({ ...form, date: '' }));
    expect(saveAll).not.toHaveBeenCalled();
  });
});

describe('transfer that cannot be edited', () => {
  const withoutLink = () => { delete (saved[0] as any).transfer; };
  const withoutOther = () => { saved = [saved[0]]; };
  const withDeletedOther = () => { saved[1]._deletedAt = new Date(); };

  it.each([['no transferId', withoutLink], ['a missing side', withoutOther], ['a deleted side', withDeletedOther]])(
    'warns and saves nothing with %s', async (_, prepare) => {
      prepare();
      const result = await openTransfer('out');
      expect(result.current.warning).toBeTruthy();
      expect(result.current.watch('fromAccount')).toBe('a');
      expect(result.current.watch('toAccount')).toBe('');
      await act(async () => result.current.onSubmit({ ...form, amount: 90 }));
      expect(window.alert).toHaveBeenCalled();
      expect(saveAll).not.toHaveBeenCalled();
    });

  it('blocks the save when the other side disappears while editing', async () => {
    const result = await openTransfer('out');
    withDeletedOther();
    await act(async () => result.current.onSubmit({ ...form, amount: 90 }));
    expect(window.alert).toHaveBeenCalled();
    expect(saveAll).not.toHaveBeenCalled();
  });

  it.each(['transfer', 'account'])('says that the %s does not exist instead of showing a form', async (kind) => {
    const { result } = renderHook(
      () => (kind === 'transfer' ? useCreateTransferModel() : useAccountTransactionModel()),
      { wrapper: wrapper(`${base}/${kind}/gone`, `${base}/${kind}/:id`) }
    );
    await waitFor(() => expect(result.current.opening?.state).toBe('missing'));
  });

  it.each(['transfer', 'account'])('does not create a record while the %s is loading', async (kind) => {
    const { result } = renderHook(
      () => (kind === 'transfer' ? useCreateTransferModel() : useAccountTransactionModel()),
      { wrapper: wrapper(`${base}/${kind}/out`, `${base}/${kind}/:id`) }
    );
    const account = { account: 'a', amount: 1, description: 'x', date: '2026-03-01', category: '', tags: [], notes: '', isPaid: true };
    await act(async () => (result.current.onSubmit as any)({ ...form, ...account }));
    expect(set).not.toHaveBeenCalled();
    expect(saveAll).not.toHaveBeenCalled();
  });
});
