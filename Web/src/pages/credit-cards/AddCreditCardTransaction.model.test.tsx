import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CreditCard, CreditCardRegistry } from '@models';
import { InvoiceService } from '../../data/service/InvoiceService';
import { useInvoicesListModel } from '@pages/transactions/InvoicesList.model';
import { useAddCreditCardTransactionModel } from './AddCreditCardTransaction.model';
import AddCreditCardTransactionPage from './AddCreditCardTransaction.page';

const { repositories } = vi.hoisted(() => ({ repositories: {} as any }));
vi.mock('@repositories', () => ({ default: () => repositories, waitUntilReady: async () => undefined }));
// The invoice screen used below reads through the real invoice service, over the same fake repositories
vi.mock('@services', async (importOriginal) => ({
  ...await importOriginal<object>(),
  getServices: () => ({ invoices: new InvoiceService(repositories.creditCardsInvoices, repositories.creditCardsTransactions) }),
}));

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
  card: 'card', date: '2026-10-05', invoiceMonth: '2026-11', amount: 100, description: 'Geladeira', category: 'cat', tags: ['casa'], notes: 'n', isInstallment: true, installments: 3,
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
    // jsdom has none, and the switch of the form needs it
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    repositories.accounts = { getCacheWithBank: () => [], getLocalById: () => undefined, addUpdatedEventListenner: () => () => undefined };
    const card = new CreditCard('card', 'Cartão', 1000, 'Visa', 'acc', 10, 20);
    const listen = () => () => undefined;
    repositories.creditCards = {
      getCacheWithBank: () => [{ ...card, bank: {} }], getLocalById: () => card, addUpdatedEventListenner: listen,
    };
    repositories.categories = { getCache: () => [], getLocalById: () => undefined, addUpdatedEventListenner: listen };
    repositories.creditCardsInvoices = { loadInvoiceMonth: async () => ({ complete: true, items: [] }), addUpdatedEventListenner: listen };
    repositories.creditCardsTransactions = {
      loadById: async (id: string) => saved.find((item) => item.id === id), set, saveAll, newId: () => crypto.randomUUID(), addUpdatedEventListenner: listen,
      loadInvoiceMonth: async (year: number, month: number) => ({ complete: true, items: saved.filter((item) => item.year === year && item.month === month) }),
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

  it('saves a refund as negative and never splits it', async () => {
    const result = await open();
    act(() => result.current.setKind('refund'));
    await act(async () => result.current.onSubmit(form));
    expect(saveAll).not.toHaveBeenCalled();
    expect(set.mock.calls[0][0]).toMatchObject({ value: -100, installment: undefined });
  });

  it('lets an old purchase saved as negative be corrected, and the day of the purchase be changed', async () => {
    saved = [new CreditCardRegistry('r1', 'card', 12, 2026, new Date(2026, 9, 5, 14), 'Livro', -30)];
    const result = await open('/entry/r1', '/entry/:id');
    await waitFor(() => expect(result.current.kind).toBe('refund'));
    act(() => result.current.setKind('purchase'));
    await act(async () => result.current.onSubmit({ ...form, isInstallment: false, amount: 30, date: '2026-09-01' }));
    expect(set.mock.calls[0][0]).toMatchObject({ id: 'r1', value: 30, date: new Date(2026, 8, 1) });
  });

  it('previews the installments with the values, names and day that are saved', async () => {
    repositories.categories.getCache = () => [{ id: 'cat', name: 'Casa' }];
    const listen = () => () => undefined;
    repositories.categories.addUpdatedEventListenner = listen;
    render(<MemoryRouter><AddCreditCardTransactionPage /></MemoryRouter>);
    fireEvent.change(await screen.findByLabelText(Lang.entryKind.purchaseDate), { target: { value: '2026-12-10' } });
    fireEvent.click(screen.getByRole('switch'));
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '3' } });
    fireEvent.change(screen.getByDisplayValue('0,00'), { target: { value: '10000' } });

    // The matcher reads the non-breaking space of the currency format as a plain one
    const money = (value: string) => `R$ ${value}`;
    expect(screen.getByText(`1x ${money('33,34')} + 2x ${money('33,33')}`)).toBeInTheDocument();
    expect(screen.getAllByText('Cartão').length).toBeGreaterThan(3);
    expect(screen.queryByText('card')).toBeNull();
    expect(screen.getAllByText((_, node) => node?.textContent === 'Compra: 10/12/2026')).toHaveLength(3);
  });

  it('suggests the invoice from the card and the day until the person picks one', async () => {
    const result = await open();
    const set = (field: 'date' | 'invoiceMonth' | 'card', value: string) => act(() => result.current.setValue(field, value));
    const month = () => result.current.watch('invoiceMonth');

    set('date', '2026-12-09');
    expect(month()).toBe('2026-12');
    // On the closing day it already goes to the next one
    set('date', '2026-12-10');
    expect(month()).toBe('2027-01');
    expect(result.current.invoicePeriod).toEqual({ closing: new Date(2027, 0, 10), due: new Date(2027, 0, 20) });

    set('invoiceMonth', '2027-05');
    set('date', '2026-03-01');
    expect(month()).toBe('2027-05');
    set('card', 'other');
    expect(month()).toBe('2026-03');
  });

  it('keeps the saved invoice of an entry until its day changes', async () => {
    // Saved in the invoice suggested for its day
    saved = [new CreditCardRegistry('r1', 'card', 10, 2026, new Date(2026, 9, 5), 'Livro', 30)];
    const result = await open('/entry/r1', '/entry/:id');
    await waitFor(() => expect(result.current.watch('amount')).toBe(30));
    expect(result.current.watch('invoiceMonth')).toBe('2026-10');
    act(() => result.current.setValue('date', '2026-10-15'));
    expect(result.current.watch('invoiceMonth')).toBe('2026-11');
    act(() => result.current.setValue('date', '2026-10-05'));
    expect(result.current.watch('invoiceMonth')).toBe('2026-10');
  });

  it('does not offer an archived card to a new entry, and keeps it on an entry that uses it', async () => {
    const card = { id: 'card', name: 'Cartão', closingDay: 10, dueDay: 20, archived: true, bank: {} };
    repositories.creditCards.getCacheWithBank = () => [card];
    const created = renderHook(useAddCreditCardTransactionModel, { wrapper: wrapper('/create?card=card', '/create') }).result;
    await act(async () => undefined);
    expect(created.current.cards).toEqual([]);
    expect(created.current.watch('card')).toBe('');

    saved = [new CreditCardRegistry('r1', 'card', 10, 2026, new Date(2026, 9, 5), 'Livro', 30)];
    const edited = renderHook(useAddCreditCardTransactionModel, { wrapper: wrapper('/entry/r1', '/entry/:id') }).result;
    await waitFor(() => expect(edited.current.cards.map(({ value }) => value)).toEqual(['card']));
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
