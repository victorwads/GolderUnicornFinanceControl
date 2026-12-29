import { describe, expect, it } from 'vitest';
import { CreditCardInvoice, CreditCardRegistry } from '@models';
import {
  changeInvoicePayment, closeInvoice, getInvoiceId, InvoiceStateError, payInvoice, reopenInvoice, summarizeInvoice, undoInvoicePayment,
} from './invoiceRules';

const MONTH = { year: 2026, month: 12 };
const PAYMENT = { accountId: 'a', date: new Date(2026, 11, 20), amount: 800 };
const entry = (value: number, extra: object = {}) => Object.assign(
  new CreditCardRegistry('', 'c', MONTH.month, MONTH.year, new Date(2026, 10, 5), '', value), extra
);
const saved = (value: number, extra: object = {}) => Object.assign(
  new CreditCardInvoice('old', 'c', new Date(2026, 11, 1), MONTH.year, MONTH.month, value), extra
);
const summary = (invoices: CreditCardInvoice[], entries: CreditCardRegistry[]) => {
  const { state, total, entriesTotal, carriedOver, paidAmount, difference } = summarizeInvoice('c', MONTH, invoices, entries);
  return { state, total, entriesTotal, carriedOver, paidAmount, difference };
};

describe('invoice total', () => {
  it('is the sum of the purchases, refunds and installments of the month while open', () => {
    const entries = [
      entry(0.1), entry(0.2), entry(-0.05), entry(33.33, { installment: { groupId: 'g', number: 2, total: 3 } }),
      entry(500, { cardId: 'other' }), entry(500, { month: 11 }), entry(500, { year: 2027 }),
    ];
    expect(summary([], entries)).toEqual({ state: 'open', total: 33.58, entriesTotal: 33.58, carriedOver: 0, paidAmount: 0, difference: 0 });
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

describe('partial payment', () => {
  const NEXT = { year: 2027, month: 1 };
  const close = (total: number) => closeInvoice(undefined, 'c', MONTH, total);
  const next = (previous: CreditCardInvoice, values: number[] = [], invoices: CreditCardInvoice[] = []) => summarizeInvoice(
    'c', NEXT, [previous, ...invoices], values.map((value) => entry(value, { month: 1, year: 2027 }))
  );

  it.each([[500, 300], [600, 200], [800, 0], [900, -100], [799.99, 0.01]])('paying %d of 800 carries %d over to January', (amount, carriedOver) => {
    const paid = payInvoice(close(800), { ...PAYMENT, amount });
    expect(paid).toMatchObject({ value: 800, paidValue: amount, paidAmount: amount });
    expect(next(paid)).toMatchObject({ state: 'open', carriedOver, entriesTotal: 0, total: carriedOver, difference: 0 });
    expect(next(paid, [50.5])).toMatchObject({ carriedOver, total: Math.round((carriedOver + 50.5) * 100) / 100 });
  });

  it('follows the edited, undone and reopened payment, without a copy', () => {
    const paid = payInvoice(close(800), { ...PAYMENT, amount: 500 });
    const edited = changeInvoicePayment(paid, { ...PAYMENT, amount: 600 });
    expect(next(edited).carriedOver).toBe(200);
    const undone = undoInvoicePayment(edited);
    expect(next(undone).carriedOver).toBe(0);
    expect(next(reopenInvoice(undone)).carriedOver).toBe(0);
    expect(next(closeInvoice(paid, 'c', MONTH, 1000)).carriedOver).toBe(500);
  });

  it('a closed invoice keeps its total, and what is not known absorbs the difference', () => {
    const paid = payInvoice(close(800), { ...PAYMENT, amount: 500 });
    const january = closeInvoice(undefined, 'c', NEXT, 1000);
    expect(next(paid, [600], [january])).toMatchObject({ state: 'closed', total: 1000, carriedOver: 300, difference: 100 });
    // Editing the previous one, or any entry, moves only the difference
    const edited = changeInvoicePayment(paid, { ...PAYMENT, amount: 800 });
    expect(next(edited, [600, 500], [january])).toMatchObject({ total: 1000, carriedOver: 0, difference: -100 });
  });

  it('does not chain: only the invoice right before counts, and only when it was paid', () => {
    const paid = payInvoice(close(800), { ...PAYMENT, amount: 500 });
    const february = { year: 2027, month: 2 };
    expect(summarizeInvoice('c', february, [paid], []).carriedOver).toBe(0);
    expect(next(close(800)).carriedOver).toBe(0);
  });

  it('takes the credit of an invoice closed with a negative total, once', () => {
    const credit = close(-50);
    expect(next(credit)).toMatchObject({ state: 'open', carriedOver: -50, total: -50, difference: 0 });
    expect(next(credit, [80])).toMatchObject({ carriedOver: -50, total: 30 });
    // Closing January takes the credit in its total, and February only has what January left
    const january = closeInvoice(undefined, 'c', NEXT, -20);
    expect(next(credit, [30], [january])).toMatchObject({ total: -20, carriedOver: -50, difference: 0 });
    const february = { year: 2027, month: 2 };
    expect(summarizeInvoice('c', february, [credit, january], []).carriedOver).toBe(-20);
    expect(summarizeInvoice('c', february, [credit, closeInvoice(undefined, 'c', NEXT, 30)], []).carriedOver).toBe(0);
    // Not while it is open, nor from the ones saved before
    expect(next(reopenInvoice(credit)).carriedOver).toBe(0);
    expect(next(saved(-50)).carriedOver).toBe(0);
    expect(next(close(0)).carriedOver).toBe(0);
  });

  it('never comes from invoices saved before, whose paid value is not reliable', () => {
    const old = saved(800, { paymentDate: PAYMENT.date, paymentAccountId: 'a', paidValue: 500 });
    expect(old.paidAmount).toBe(800);
    expect(next(old).carriedOver).toBe(0);
    expect(summary([old], [])).toMatchObject({ state: 'paid', total: 800, paidAmount: 800 });
    // Until it is undone and paid here
    const again = payInvoice(undoInvoicePayment(old), { ...PAYMENT, amount: 500 });
    expect(next(again).carriedOver).toBe(300);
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

  it('pays once, even when repeated, and undoing goes back to closed', () => {
    const paid = payInvoice(closeInvoice(undefined, 'c', MONTH, 800), PAYMENT);
    expect(payInvoice(paid, PAYMENT)).toBe(paid);
    expect(changeInvoicePayment(paid, PAYMENT)).toBe(paid);
    expect(() => payInvoice(paid, { ...PAYMENT, accountId: 'b' })).toThrow(InvoiceStateError);
    const undone = undoInvoicePayment(paid);
    expect(undone).toMatchObject({ value: 800, paidValue: undefined, paymentAccountId: undefined, paymentDate: undefined });
    expect(summary([undone], [])).toMatchObject({ state: 'closed', total: 800, paidAmount: 0 });
    expect(undoInvoicePayment(undone)).toBe(undone);
  });

  it.each([
    ['here', () => payInvoice(saved(800), { ...PAYMENT, amount: 500 }), 500],
    ['before this screen', () => saved(800, { paymentDate: PAYMENT.date, paymentAccountId: 'a', paidValue: 500 }), 800],
  ])('changing the total of an invoice paid %s does not change what left the account', (_, create, left) => {
    const paid = create();
    const changed = closeInvoice(paid, 'c', MONTH, 750);
    expect([paid.paidAmount, changed.paidAmount, changed.value]).toEqual([left, left, 750]);
    expect(changed.paymentDate).toEqual(paid.paymentDate);
  });

  it('only pays what is closed, and only reopens what is not paid', () => {
    const open = reopenInvoice(saved(800));
    expect(summary([open], [entry(700)])).toMatchObject({ state: 'open', total: 700, difference: 0 });
    expect(reopenInvoice(open)).toBe(open);
    expect(() => payInvoice(open, PAYMENT)).toThrow(InvoiceStateError);
    expect(() => payInvoice(undefined, PAYMENT)).toThrow(InvoiceStateError);
    expect(() => changeInvoicePayment(saved(5), PAYMENT)).toThrow(InvoiceStateError);
    [0, -5, 0.001, NaN].forEach((amount) => expect(() => payInvoice(saved(5), { ...PAYMENT, amount })).toThrow(InvoiceStateError));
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
