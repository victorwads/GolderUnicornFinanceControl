import { describe, expect, it } from 'vitest';
import { CreditCard } from '../CreditCard';
import { CreditCardRegistry } from './CreditCardRegistry';

const card = new CreditCard('card', 'Card', 1000, 'Visa', 'account', 10, 20);

describe('CreditCardRegistry.calcInvoiceDate', () => {
  it.each([
    // [purchase date, invoice month, invoice year]
    [new Date(2026, 2, 9), 4, 2026],
    [new Date(2026, 2, 10), 5, 2026],
    [new Date(2026, 9, 10), 12, 2026],
    [new Date(2026, 10, 9), 12, 2026],
    [new Date(2026, 10, 10), 1, 2027],
    [new Date(2026, 11, 9), 1, 2027],
    [new Date(2026, 11, 10), 2, 2027],
  ])('resolves %s to %i/%i', (date, month, year) => {
    expect(CreditCardRegistry.calcInvoiceDate(card, date)).toEqual({ month, year });
  });
});
