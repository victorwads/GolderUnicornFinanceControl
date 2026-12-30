import { describe, expect, it } from 'vitest';
import { CreditCard } from '../CreditCard';
import { CreditCardRegistry } from './CreditCardRegistry';
import { getInvoiceDates, suggestChangedInvoice, suggestInvoice } from './invoiceMonth';

const card = (closingDay: number, dueDay: number, id = 'c') => new CreditCard(id, '', 0, 'Visa', 'a', closingDay, dueDay);
const day = (text: string) => { const [y, m, d] = text.split('-').map(Number); return new Date(y, m - 1, d, 14, 30); };
const key = ({ year, month }: { year: number; month: number }) => `${year}-${String(month).padStart(2, '0')}`;

describe('suggested invoice', () => {
  it.each([
    [1, 10, '2026-12-29', '2027-01'],
    [1, 10, '2026-12-01', '2027-01'],
    [10, 17, '2026-06-05', '2026-06'],
    [10, 17, '2026-06-10', '2026-07'],
    [25, 5, '2026-06-05', '2026-07'],
    [25, 5, '2026-06-25', '2026-08'],
    // Closes on the last day of shorter months
    [31, 10, '2026-02-27', '2026-03'],
    [31, 10, '2026-02-28', '2026-04'],
    [31, 10, '2028-02-28', '2028-03'],
    [31, 10, '2026-12-30', '2027-01'],
    [31, 10, '2026-12-31', '2027-02'],
    // Due on the closing day: it is the one of the next month
    [10, 10, '2026-06-05', '2026-07'],
  ])('closing %i, due %i, purchase on %s goes to %s', (closing, due, date, expected) => {
    expect(key(suggestInvoice(card(closing, due), day(date)))).toBe(expected);
  });

  it('always goes to the first invoice that closes after the purchase', () => {
    for (const closing of [1, 10, 15, 28, 29, 30, 31]) for (const due of [1, 5, 10, 17, 28, 31]) {
      for (let offset = 0; offset < 800; offset += 1) {
        const date = new Date(2027, 0, 1 + offset);
        const invoice = suggestInvoice(card(closing, due), date);
        const { closing: closes, due: dueDate } = getInvoiceDates(card(closing, due), invoice);
        expect(closes > date).toBe(true);
        expect((closes.getTime() - date.getTime()) / 86_400_000).toBeLessThanOrEqual(31.1);
        expect(dueDate >= closes).toBe(true);
        expect([dueDate.getFullYear(), dueDate.getMonth() + 1]).toEqual([invoice.year, invoice.month]);
      }
    }
  });

  it('shows the closing day in the previous month when it is due after the turn', () => {
    expect(getInvoiceDates(card(25, 5), { month: 1, year: 2027 })).toEqual({ closing: new Date(2026, 11, 25), due: new Date(2027, 0, 5) });
    expect(getInvoiceDates(card(1, 10), { month: 1, year: 2027 })).toEqual({ closing: new Date(2027, 0, 1), due: new Date(2027, 0, 10) });
    expect(getInvoiceDates(card(31, 10), { month: 3, year: 2026 })).toEqual({ closing: new Date(2026, 1, 28), due: new Date(2026, 2, 10) });
  });
});

describe('invoice of a purchase that changed', () => {
  const current = card(10, 17);
  const entry = (month: number, extra: object = {}) => ({ cardId: 'c', date: day('2026-06-05'), month, year: 2026, ...extra });

  it('follows the new date when it was the suggested one', () => {
    expect(suggestChangedInvoice(entry(6), current, { card: current, date: day('2026-06-12') })).toEqual({ month: 7, year: 2026 });
    const third = entry(8, { installment: { number: 3 } });
    expect(suggestChangedInvoice(third, current, { card: current, date: day('2026-06-12') })).toEqual({ month: 9, year: 2026 });
  });

  it('keeps the one chosen by the person, and older entries', () => {
    expect(suggestChangedInvoice(entry(9), current, { card: current, date: day('2026-06-12') })).toBeUndefined();
    expect(suggestChangedInvoice(entry(6, { date: undefined }), current, { card: current, date: day('2026-06-12') })).toBeUndefined();
    expect(suggestChangedInvoice(entry(6), current, { card: current, date: new Date(2026, 5, 5, 20) })).toBeUndefined();
  });

  it('always follows another card', () => {
    const other = card(25, 5, 'other');
    expect(suggestChangedInvoice(entry(9), current, { card: other, date: day('2026-06-05') })).toEqual({ month: 7, year: 2026 });
  });

  it('is the same for the assistant, where the informed invoice wins', () => {
    const cards = [current, card(25, 5, 'other')];
    const byId = (items: any[]) => ({ getCache: () => items, getLocalById: (id: string) => items.find((item) => item.id === id), entityName: '' });
    const update = (month: number, params: object) => {
      const saved = new CreditCardRegistry('r', 'c', month, 2026, day('2026-06-05'), 'x', 10);
      const repositories = {
        creditCards: byId(cards), categories: byId([]), creditCardsTransactions: { ...byId([saved]), modelClass: CreditCardRegistry },
      } as any;
      const { result } = CreditCardRegistry.metadata.from({ id: 'r', ...params } as any, repositories, true, saved as any) as any;
      return [result.month, result.year];
    };
    expect(update(6, { date: '2026-06-12T10:00' })).toEqual([7, 2026]);
    expect(update(9, { date: '2026-06-12T10:00' })).toEqual([undefined, undefined]);
    expect(update(9, { cardId: 'other' })).toEqual([7, 2026]);
    expect(update(6, { date: '2026-06-12T10:00', invoiceMonth: 12, invoiceYear: 2026 })).toEqual([12, 2026]);
    expect(update(6, { description: 'y' })).toEqual([undefined, undefined]);
  });
});
