import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CreditCard, CreditCardInvoice, CreditCardRegistry } from '@models';
import InvoicesList from '@layouts/transactions/InvoicesList';
import { InvoiceService } from '../../data/service/InvoiceService';
import { useInvoicesListModel } from './InvoicesList.model';

const { repositories, services } = vi.hoisted(() => ({ repositories: {} as any, services: {} as any }));
vi.mock('@repositories', () => ({ default: () => repositories, waitUntilReady: async () => undefined }));
vi.mock('@services', async () => ({
  ...(await import('../../data/service/invoiceRules')),
  sumBalances: (values: number[]) => values.reduce((sum, value) => sum + Math.round(value * 1000), 0) / 1000,
  getServices: () => services,
}));

const card = new CreditCard('c', 'Cartão', 1000, 'Visa', 'a', 25, 5);
const entry = (id: string, month: number, value: number, installment?: CreditCardRegistry['installment']) => new CreditCardRegistry(
  id, 'c', month, 2026, new Date(2026, 4, 10), `Compra ${id}`, value, [], undefined, undefined, undefined, installment
);
let invoices: CreditCardInvoice[];
let entries: CreditCardRegistry[];
let update: () => void;
const changeInvoice = vi.fn(async (id: string, change: (current?: CreditCardInvoice) => CreditCardInvoice) => {
  await new Promise((resolve) => setTimeout(resolve, 5));
  const next = change(invoices.find((invoice) => invoice.id === id));
  invoices = [...invoices.filter((invoice) => invoice.id !== id), next];
  update();
});
const saveAll = vi.fn(async (changes: any[]) => {
  entries = entries.map((item) => Object.assign(Object.create(CreditCardRegistry.prototype), item, changes.find(({ id }) => id === item.id)));
  update();
});

function Screen() {
  return <InvoicesList model={useInvoicesListModel()} />;
}
async function open(month = '202606') {
  render(
    <MemoryRouter initialEntries={[`/invoices/c/${month}`]}>
      <Routes><Route path="/invoices/:cardId/:selected" element={<Screen />} /></Routes>
    </MemoryRouter>
  );
  await waitFor(() => expect((screen.queryByRole('button', { name: /Fechar fatura|Alterar total/ }) as HTMLButtonElement)?.disabled).toBe(false));
}
const click = (name: string | RegExp) => fireEvent.click(screen.getAllByRole('button', { name }).at(-1)!);
const text = () => document.body.textContent!.replace(/\u00a0/g, ' ');

describe('invoice screen', () => {
  beforeEach(() => {
    (globalThis as any).CurrentLangInfo = { short: 'pt-BR' };
    globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as any;
    changeInvoice.mockClear();
    saveAll.mockClear();
    invoices = [];
    entries = [entry('1', 6, 500), entry('2', 6, 200, { groupId: 'g', number: 1, total: 2 }), entry('3', 7, 200, { groupId: 'g', number: 2, total: 2 })];
    const listeners = new Set<() => void>();
    update = () => listeners.forEach((listener) => listener());
    const listen = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
    const byMonth = (items: () => any[]) => async (year: number, month: number) => ({
      complete: true, items: items().filter((item) => item.year === year && item.month === month),
    });
    repositories.accounts = { getLocalById: () => ({ name: 'Conta' }), getCacheWithBank: () => [{ id: 'a', name: 'Conta', bank: {} }] };
    repositories.creditCards = { getLocalById: () => card, addUpdatedEventListenner: () => () => undefined };
    repositories.categories = { getLocalById: () => undefined, addUpdatedEventListenner: () => () => undefined };
    services.invoices = new InvoiceService(
      { loadInvoiceMonth: byMonth(() => invoices), addUpdatedEventListenner: listen, changeInvoice },
      { loadInvoiceMonth: byMonth(() => entries), addUpdatedEventListenner: listen, saveAll },
    );
  });

  it('closes with the total of the bank, pays part of it and shows what is not registered', async () => {
    await open();
    expect(text()).toContain('Fecha em: 25/05/2026');
    expect(text()).toContain('Vence em: 05/06/2026');
    click('Fechar fatura');
    fireEvent.change(screen.getByLabelText('Total da fatura'), { target: { value: '80000' } });
    expect(text()).toContain('Resto da fatura não cadastrado: R$ 100,00');
    fireEvent.click(screen.getByLabelText('Pagar agora'));
    fireEvent.change(screen.getByLabelText('Valor pago'), { target: { value: '50000' } });
    expect(text()).toContain('Faltam R$ 300,00');
    // Two clicks save once
    const submit = screen.getAllByRole('button', { name: 'Fechar fatura' }).at(-1)!;
    fireEvent.click(submit);
    fireEvent.click(submit);
    await waitFor(() => expect(text()).toContain('Paga em parte'));
    expect(changeInvoice).toHaveBeenCalledTimes(1);
    expect(invoices).toMatchObject([{ id: 'c_2026-06', value: 800, paidValue: 500, paymentAccountId: 'a' }]);
    expect(text()).toContain('Resto da fatura não cadastrado');
  });

  it('shows neither a total nor a state while part of the invoice is not on this device', async () => {
    const load = services.invoices.loadMonth.bind(services.invoices);
    let complete = false;
    services.invoices.loadMonth = async (month: any) => ({ ...await load(month), complete });
    render(
      <MemoryRouter initialEntries={['/invoices/c/202609']}>
        <Routes><Route path="/invoices/:cardId/:selected" element={<Screen />} /></Routes>
      </MemoryRouter>
    );
    expect(text()).not.toContain('R$ 0,00');
    await waitFor(() => expect(text()).toContain(Lang.timeline.notOnDevice));
    expect(text()).not.toMatch(/R\$ 0,00|Aberta|Falta fechar/);
    expect((screen.getByRole('button', { name: 'Fechar fatura' }) as HTMLButtonElement).disabled).toBe(true);

    complete = true;
    await act(async () => { window.dispatchEvent(new Event('online')); });
    // Now the zero is of the invoice
    await waitFor(() => expect(text()).toContain('TotalR$ 0,00'));
    expect(text()).not.toContain(Lang.timeline.notOnDevice);
  });

  it('opens the invoice when a card that was not on this device arrives', async () => {
    let arrive = () => {};
    repositories.creditCards = { getLocalById: () => undefined, addUpdatedEventListenner: (listener: () => void) => { arrive = listener; return () => undefined; } };
    render(
      <MemoryRouter initialEntries={['/invoices/c/202606']}>
        <Routes><Route path="/invoices/:cardId/:selected" element={<Screen />} /></Routes>
      </MemoryRouter>
    );
    await waitFor(() => expect(text()).toContain(Lang.timeline.notOnDevice));
    expect(text()).not.toContain('R$ 0,00');
    repositories.creditCards.getLocalById = () => card;
    act(() => arrive());
    await waitFor(() => expect(text()).toContain('TotalR$ 700,00'));
  });

  it('shows the balance of the previous invoice, which is not a purchase', async () => {
    invoices = [new CreditCardInvoice('p', 'c', new Date(2026, 5, 1), 2026, 6, 800, new Date(2026, 5, 5), 'a', 900, undefined, true)];
    await open('202607');
    await waitFor(() => expect(text()).toContain('Crédito da fatura anterior'));
    expect(text()).toContain('TotalR$ 100,00');
    act(() => {
      invoices = [Object.assign(Object.create(CreditCardInvoice.prototype), invoices[0], { paidValue: 500 })];
      update();
    });
    await waitFor(() => expect(text()).toContain('Saldo da fatura anterior'));
    expect(text()).toContain('TotalR$ 500,00');
  });

  it('moves a purchase and its following installments', async () => {
    await open();
    click('Mover compras');
    fireEvent.click(screen.getByLabelText('Compra 2'));
    expect(text()).toContain('Mover também as parcelas seguintes');
    click('Para a próxima');
    await waitFor(() => expect(saveAll).toHaveBeenCalledTimes(1));
    expect(saveAll.mock.calls[0][0]).toEqual([{ id: '2', month: 7, year: 2026 }, { id: '3', month: 8, year: 2026 }]);
    await waitFor(() => expect(text()).not.toContain('Compra 2'));
    expect(text()).not.toContain('Selecionadas');
  });

  it('keeps the dialog open when another device changed the invoice', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    invoices = [new CreditCardInvoice('x', 'c', new Date(2026, 5, 1), 2026, 6, 800)];
    await open();
    click('Pagar');
    invoices = [new CreditCardInvoice('x', 'c', new Date(2026, 5, 1), 2026, 6, 800, new Date(2026, 5, 2), 'b', 800, undefined, true)];
    click('Pagar');
    await waitFor(() => expect(changeInvoice).toHaveBeenCalledTimes(1));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(invoices[0].paymentAccountId).toBe('b');
    expect(screen.getByLabelText('Valor pago')).toBeTruthy();
  });
});
