import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CreditCard, CreditCardInvoice, CreditCardRegistry } from '@models';
import { useInvoicesListModel } from '@pages/transactions/InvoicesList.model';
import { useAddCreditCardTransactionModel } from './AddCreditCardTransaction.model';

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

const form = {
  card: 'card', invoiceMonth: '2026-11', amount: 100, description: 'Geladeira', category: 'cat', tags: ['casa'], notes: 'n', isInstallment: true, installments: 3,
};

describe('credit card entries', () => {
  let saved: CreditCardRegistry[] = [];
  const set = vi.fn(async (_: CreditCardRegistry) => undefined);
  const saveAll = vi.fn(async (_: CreditCardRegistry[]) => undefined);

  beforeEach(() => {
    saved = [];
    set.mockClear();
    saveAll.mockClear();
    window.alert = vi.fn();
    (globalThis as any).CurrentLangInfo = { short: 'pt-BR' };
    const card = new CreditCard('card', 'Cartão', 1000, 'Visa', 'acc', 10, 20);
    const listen = () => () => undefined;
    repositories.creditCards = {
      getCacheWithBank: () => [{ ...card, bank: {} }], getLocalById: () => card, addUpdatedEventListenner: listen,
    };
    repositories.categories = { getCache: () => [], getLocalById: () => undefined, addUpdatedEventListenner: listen };
    repositories.creditCardsInvoices = { getInvoices: () => [], addUpdatedEventListenner: listen };
    repositories.creditCardsTransactions = {
      getLocalById: (id: string) => saved.find((item) => item.id === id), set, saveAll, addUpdatedEventListenner: listen,
      getRegistriesByInvoice: ({ year, month }: CreditCardInvoice) => saved.filter((item) => item.year === year && item.month === month),
    };
  });

  async function open(path = '/create', pattern = path) {
    const { result } = renderHook(useAddCreditCardTransactionModel, { wrapper: wrapper(path, pattern) });
    await waitFor(() => expect(result.current.cards).toHaveLength(1));
    return result;
  }

  it('saves one entry per installment in consecutive invoices', async () => {
    const result = await open();
    await act(async () => result.current.onSubmit(form));
    const entries = saveAll.mock.calls[0][0];
    expect(set).not.toHaveBeenCalled();
    expect(entries.map(({ month, year, value }) => [month, year, value])).toEqual([[11, 2026, 33.34], [12, 2026, 33.33], [1, 2027, 33.33]]);
    expect(entries.map(({ installment }) => [installment?.number, installment?.total])).toEqual([[1, 3], [2, 3], [3, 3]]);
    expect(new Set(entries.map(({ installment }) => installment?.groupId)).size).toBe(1);
    expect(new Set(entries.map(({ id }) => id)).size).toBe(3);
    entries.forEach((entry) => expect(entry).toMatchObject({
      cardId: 'card', description: 'Geladeira', categoryId: 'cat', tags: ['casa'], observation: 'n', date: entries[0].date,
    }));
  });

  it.each([[{ isInstallment: false }], [{ installments: 1 }]])('saves a single purchase with the total: %j', async (change) => {
    const result = await open();
    await act(async () => result.current.onSubmit({ ...form, ...change }));
    expect(saveAll).not.toHaveBeenCalled();
    expect(set.mock.calls[0][0]).toMatchObject({ value: 100, month: 11, year: 2026, installment: undefined });
  });

  it.each([NaN, 0, 2.5, 25])('refuses %d installments', async (installments) => {
    const result = await open();
    await act(async () => result.current.onSubmit({ ...form, installments }));
    expect(window.alert).toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
    expect(saveAll).not.toHaveBeenCalled();
  });

  it.each([['purchase', 33.33, 40], ['refund', -33.33, -40]])('edits a %s keeping its sign, date and installment', async (_, value, expected) => {
    const installment = { groupId: 'g', number: 2, total: 3 };
    const date = new Date(2026, 9, 5, 14);
    saved = [new CreditCardRegistry('r1', 'card', 12, 2026, date, 'Geladeira', value, [], undefined, undefined, undefined, installment)];
    const result = await open('/entry/r1', '/entry/:id');
    await waitFor(() => expect(result.current.watch('amount')).toBe(33.33));
    await act(async () => result.current.onSubmit({ ...form, isInstallment: false, amount: 40 }));
    expect(set.mock.calls[0][0]).toMatchObject({ id: 'r1', value: expected, date, installment });
  });

  it('does not split an existing entry', async () => {
    saved = [new CreditCardRegistry('r1', 'card', 12, 2026, new Date(), 'Geladeira', 100)];
    const result = await open('/entry/r1', '/entry/:id');
    await waitFor(() => expect(result.current.watch('amount')).toBe(100));
    await act(async () => result.current.onSubmit(form));
    expect(window.alert).toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
    expect(saveAll).not.toHaveBeenCalled();
  });

  it('shows purchases as expenses, refunds as income and the installment in the invoice', async () => {
    const date = new Date(2026, 9, 5);
    saved = [
      new CreditCardRegistry('r3', 'card', 12, 2026, date, 'Compra', 50),
      new CreditCardRegistry('r2', 'card', 12, 2026, date, 'Estorno', -20),
      new CreditCardRegistry('r1', 'card', 12, 2026, date, 'Parcela', 33.33, [], undefined, undefined, undefined, { groupId: 'g', number: 2, total: 3 }),
    ];
    const { result } = renderHook(useInvoicesListModel, { wrapper: wrapper('/invoices/card/202612', '/invoices/:cardId/:selected') });
    await waitFor(() => expect(result.current.currentInvoice.transactions).toHaveLength(3));
    const { transactions, totalAmount } = result.current.currentInvoice;
    expect(transactions.map(({ type, amount }) => [type, amount])).toEqual([['expense', 50], ['income', 20], ['expense', 33.33]]);
    expect(totalAmount).toBeCloseTo(63.33, 2);
    expect(result.current.groupedTransactions?.installments.map((item) => item.installmentInfo)).toEqual(['2/3']);
    expect(result.current.groupedTransactions?.single).toHaveLength(2);
  });
});
