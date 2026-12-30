import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type AccountsRegistry, RegistryType } from '@models';
import AddAccountTransactionPage from '@pages/accounts/AddAccountTransaction.page';
import CreateTransferPage from './CreateTransfer.page';

const { repositories } = vi.hoisted(() => ({ repositories: {} as any }));
vi.mock('@repositories', () => ({ default: () => repositories, waitUntilReady: async () => undefined }));

process.env.TZ = 'America/Sao_Paulo';

const set = vi.fn(async (_: AccountsRegistry) => undefined);
const saveAll = vi.fn(async (_: any[]) => undefined);

beforeEach(() => {
  set.mockClear();
  saveAll.mockClear();
  (globalThis as any).CurrentLangInfo = { short: 'pt-BR' };
  window.alert = vi.fn();
  // The list of options uses both, and jsdom has neither
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
  repositories.accounts = { getCacheWithBank: () => ['Carteira', 'Nubank', 'Poupança'].map((name) => ({ id: name.toLowerCase(), name, bank: {} })) };
  repositories.categories = { getCache: () => [] };
  repositories.accountTransactions = { set, saveAll };
});

async function open(path: string, page: ReactNode) {
  const { container } = render(
    <MemoryRouter initialEntries={[path]}><Routes>
      <Route path={path} element={page} />
      <Route path="*" element={<p>saiu</p>} />
    </Routes></MemoryRouter>
  );
  await waitFor(() => expect(screen.getAllByRole('combobox')[0].textContent).toBe('Carteira'));
  return {
    fill: (selector: string, value: string) => fireEvent.change(container.querySelector(selector)!, { target: { value } }),
    amount: (value: string) => fireEvent.change(screen.getByDisplayValue('0,00'), { target: { value } }),
    choose: (index: number, option: string) => {
      fireEvent.click(screen.getAllByRole('combobox')[index]);
      fireEvent.click(screen.getByRole('option', { name: option }));
    },
    save: () => fireEvent.click(screen.getByRole('button', { name: Lang.commons.save })),
  };
}

describe('what a new entry saves, from the form of the screen', () => {
  it.each([
    ['an expense', 'expense', undefined, -12.34],
    ['an income', 'income', undefined, 12.34],
    ['an income chosen in the form of an expense', 'expense', () => Lang.registry.income, 12.34],
  ])('%s', async (_, route, kind, value) => {
    const form = await open(`/timeline/entry/account/${route}/create`, <AddAccountTransactionPage />);
    if (kind) fireEvent.click(screen.getByText(kind(), { exact: true }));
    form.choose(0, 'Nubank');
    form.amount('1234');
    form.fill('input[name=description]', 'Teste');
    form.fill('input[type=date]', '2026-03-01');
    form.save();
    await screen.findByText('saiu');
    expect(set).toHaveBeenCalledTimes(1);
    expect(set.mock.calls[0][0]).toMatchObject({
      type: RegistryType.ACCOUNT, accountId: 'nubank', value, description: 'Teste', date: new Date(2026, 2, 1),
    });
  });

  it('a transfer leaves the source and enters the target', async () => {
    const form = await open('/timeline/entry/transfer/create', <CreateTransferPage />);
    form.choose(0, 'Poupança');
    form.choose(1, 'Carteira');
    form.amount('2500');
    form.fill('input[type=date]', '2026-01-01');
    form.save();
    await screen.findByText('saiu');
    expect(saveAll).toHaveBeenCalledTimes(1);
    const [legs] = saveAll.mock.calls[0];
    const { transferId } = legs[0].transfer;
    expect(transferId).toBeTruthy();
    const common = { type: RegistryType.TRANSFER, date: new Date(2026, 0, 1), transfer: { transferId, sourceAccountId: 'poupança', targetAccountId: 'carteira' } };
    expect(legs).toMatchObject([{ accountId: 'poupança', value: -25, ...common }, { accountId: 'carteira', value: 25, ...common }]);
    expect(legs).toHaveLength(2);
  });

  it('a transfer to the same account is refused', async () => {
    const form = await open('/timeline/entry/transfer/create', <CreateTransferPage />);
    form.choose(1, 'Carteira');
    form.amount('2500');
    form.save();
    await waitFor(() => expect(window.alert).toHaveBeenCalledTimes(1));
    expect(saveAll).not.toHaveBeenCalled();
    expect(screen.queryByText('saiu')).toBeNull();
  });
});
