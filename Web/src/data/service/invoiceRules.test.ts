import { describe, expect, it } from 'vitest';
import { CreditCardInvoice, CreditCardRegistry } from '@models';
import {
  closeInvoice, getInvoiceId, InvoiceStateError, payInvoice, reopenInvoice, summarizeInvoice, undoInvoicePayment,
} from './invoiceRules';

const MONTH = { year: 2026, month: 12 };
const PAYMENT = { accountId: 'a', date: new Date(2026, 11, 20) };
const entry = (value: number, extra: object = {}) => Object.assign(
  new CreditCardRegistry('', 'c', MONTH.month, MONTH.year, new Date(2026, 10, 5), '', value), extra
);
const saved = (value: number, extra: object = {}) => Object.assign(
  new CreditCardInvoice('old', 'c', new Date(2026, 11, 1), MONTH.year, MONTH.month, value), extra
);
const summary = (invoices: CreditCardInvoice[], entries: CreditCardRegistry[]) => {
  const { state, total, entriesTotal, difference } = summarizeInvoice('c', MONTH, invoices, entries);
  return { state, total, entriesTotal, difference };
};

describe('invoice total', () => {
  it('is the sum of the purchases, refunds and installments of the month while open', () => {
    const entries = [
      entry(0.1), entry(0.2), entry(-0.05), entry(33.33, { installment: { groupId: 'g', number: 2, total: 3 } }),
      entry(500, { cardId: 'other' }), entry(500, { month: 11 }), entry(500, { year: 2027 }),
    ];
    expect(summary([], entries)).toEqual({ state: 'open', total: 33.58, entriesTotal: 33.58, difference: 0 });
  });

  it.each([
    ['not registered', 800, [700], 100],
    ['more than the total', 700, [700, 0.01], -0.01],
    ['equal', 700.1, [700, 0.1], 0],
    ['without entries', 800, [], 800],
    ['with a refund', 800, [900, -150], 50],
  ])('is the informed one after closing: %s', (_, total, values, difference) => {
    expect(summary([saved(total, { closed: true })], values.map((value) => entry(value)))).toMatchObject({ state: 'closed', total, difference });
  });

  it('keeps the total of the invoices saved before, which are closed', () => {
    expect(summary([saved(123.45)], [entry(100)])).toMatchObject({ state: 'closed', total: 123.45, difference: 23.45 });
    const paid = saved(50, { paymentDate: PAYMENT.date, paymentAccountId: 'a', paidValue: 50 });
    expect(summary([paid], [])).toMatchObject({ state: 'paid', total: 50 });
    // Imported without a payment date
    const imported = saved(50, { paymentDate: new Date(0), paymentAccountId: 'a', paidValue: null });
    expect(summary([imported], [])).toMatchObject({ state: 'closed', total: 50 });
  });

  it('shows old duplicates, preferring the paid one', () => {
    const paid = saved(50, { id: 'z', paymentDate: PAYMENT.date, paymentAccountId: 'a', paidValue: 50 });
    const result = summarizeInvoice('c', MONTH, [saved(40, { id: 'b' }), paid, saved(30, { id: 'a', closed: false })], []);
    expect([result.invoice?.id, ...result.duplicates.map(({ id }) => id)]).toEqual(['z', 'b', 'a']);
  });
});

describe('invoice changes', () => {
  it('closes with a predictable id, keeps the cents and does nothing when repeated', () => {
    const closed = closeInvoice(undefined, 'c', MONTH, 0.1 + 0.2);
    expect(closed).toMatchObject({ id: 'c_2026-12', cardId: 'c', year: 2026, month: 12, value: 0.3, closed: true });
    expect(closed.id).toBe(getInvoiceId('c', MONTH));
    expect(closeInvoice(closed, 'c', MONTH, 0.3)).toBe(closed);
    expect(() => closeInvoice(undefined, 'c', MONTH, NaN)).toThrow(InvoiceStateError);
  });

  it('closes and pays the whole total, and undoing goes back to closed', () => {
    const paid = payInvoice(closeInvoice(undefined, 'c', MONTH, 800), PAYMENT);
    expect(paid).toMatchObject({ value: 800, paidValue: 800, paymentAccountId: 'a', paymentDate: PAYMENT.date });
    expect(payInvoice(paid, PAYMENT)).toBe(paid);
    expect(() => payInvoice(paid, { ...PAYMENT, accountId: 'b' })).toThrow(InvoiceStateError);
    const undone = undoInvoicePayment(paid);
    expect(undone).toMatchObject({ value: 800, paidValue: undefined, paymentAccountId: undefined, paymentDate: undefined });
    expect(summary([undone], [])).toMatchObject({ state: 'closed', total: 800 });
    expect(undoInvoicePayment(undone)).toBe(undone);
  });

  it('changes the total of a paid invoice together with what was paid', () => {
    const paid = payInvoice(saved(800), PAYMENT);
    expect(closeInvoice(paid, 'c', MONTH, 750)).toMatchObject({ value: 750, paidValue: 750, paymentAccountId: 'a' });
    expect(() => closeInvoice(paid, 'c', MONTH, 0)).toThrow(InvoiceStateError);
  });

  it('only pays what is closed and has a total, and only reopens what is not paid', () => {
    const open = reopenInvoice(saved(800));
    expect(summary([open], [entry(700)])).toMatchObject({ state: 'open', total: 700, difference: 0 });
    expect(reopenInvoice(open)).toBe(open);
    expect(() => payInvoice(open, PAYMENT)).toThrow(InvoiceStateError);
    expect(() => payInvoice(undefined, PAYMENT)).toThrow(InvoiceStateError);
    expect(() => payInvoice(saved(0), PAYMENT)).toThrow(InvoiceStateError);
    expect(() => payInvoice(saved(-5), PAYMENT)).toThrow(InvoiceStateError);
    expect(() => payInvoice(saved(5), { ...PAYMENT, date: new Date(NaN) })).toThrow(InvoiceStateError);
    expect(() => reopenInvoice(payInvoice(saved(800), PAYMENT))).toThrow(InvoiceStateError);
    expect(closeInvoice(open, 'c', MONTH, 800)).toMatchObject({ id: 'old', closed: true, value: 800 });
  });

  it('keeps what it does not know about, such as import data', () => {
    const imported = saved(10, { importInfo: 'x', _createdAt: new Date(2020, 0, 1) });
    expect(payInvoice(imported, PAYMENT)).toMatchObject({ importInfo: 'x', _createdAt: new Date(2020, 0, 1) });
    expect(imported.paidValue).toBeUndefined();
  });
});
