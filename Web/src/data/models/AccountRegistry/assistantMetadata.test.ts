import { describe, expect, it } from 'vitest';
import { CreditCard } from '../CreditCard';
import { CreditCardRegistry } from './CreditCardRegistry';
import { RecurrentTransaction } from './RecurrentTransaction';
import { RegistryType } from './Transaction';
import { toSignedValue } from './signedValue';
import { TransferTransaction } from './TransferRegistry';

const cards = [new CreditCard('card', 'Card', 1000, 'Visa', 'acc', 10, 20)];
const accounts = [{ id: 'acc' }, { id: 'acc2' }];
const repo = (items: any[], modelClass?: any) => ({
  modelClass, entityName: 'Entity', getCache: () => items,
  getLocalById: (id: string) => items.find((item) => item.id === id),
});
function repositories(saved: { card?: CreditCardRegistry; recurrent?: RecurrentTransaction } = {}): any {
  return {
    accounts: repo(accounts), categories: repo([]), creditCards: repo(cards),
    creditCardsTransactions: repo(saved.card ? [saved.card] : [], CreditCardRegistry),
    recurrentTransactions: repo(saved.recurrent ? [saved.recurrent] : [], RecurrentTransaction),
  };
}
const ok = (result: any) => {
  expect(result).toMatchObject({ success: true });
  return result.result;
};
const cardFrom = CreditCardRegistry.metadata.from as any;
const recurrentFrom = RecurrentTransaction.metadata2.from as any;
const transferFrom = TransferTransaction.metadata2.from as any;
const purchase = { cardId: 'card', description: 'Mercado', date: '2026-03-05T12:00' };
const recurrence = { description: 'Netflix', date: '2026-03-05T12:00', recurrencyDay: 5 };

describe('card values from the assistant', () => {
  it.each([['purchase', -50, 50], ['refund', 50, -50]])('stores and reads back a %s', (_, signed, stored) => {
    const created = ok(cardFrom({ ...purchase, value: signed }, repositories()));
    expect(created.value).toBe(stored);
    expect(toSignedValue(created)).toBe(signed);
    created.id = 'r1';
    const repos = repositories({ card: created });
    expect(ok(cardFrom({ id: 'r1', description: 'Outro' }, repos, true))).not.toHaveProperty('value');
    expect(ok(cardFrom({ id: 'r1', value: signed }, repos, true)).value).toBe(stored);
  });

  it('tells the model which sign to use', () => {
    expect(CreditCardRegistry.metadata.aiToolCreator.properties.value?.description).toMatch(/negativo.*compra.*positivo.*estorno/i);
  });
});

describe('card invoice from the assistant', () => {
  const saved = () => new CreditCardRegistry('r1', 'card', 3, 2026, new Date(2026, 2, 5, 12), 'Mercado', 50);

  it('recalculates the invoice when the purchase date changes', () => {
    const result = ok(cardFrom({ id: 'r1', date: '2026-11-20T12:00' }, repositories({ card: saved() }), true));
    expect(result).toMatchObject({ month: 12, year: 2026 });
  });

  it('uses the record given as oldData', () => {
    const result = ok(cardFrom({ id: 'r1', date: '2026-11-20T12:00' }, repositories(), true, saved()));
    expect(result).toMatchObject({ month: 12, year: 2026 });
  });

  it('keeps an invoice informed by the user and unrelated updates', () => {
    const repos = repositories({ card: saved() });
    const informed = ok(cardFrom({ id: 'r1', date: '2026-11-20T12:00', invoiceMonth: 12, invoiceYear: 2026 }, repos, true));
    expect(informed).toMatchObject({ month: 12, year: 2026 });
    expect(ok(cardFrom({ id: 'r1', description: 'x' }, repos, true))).not.toHaveProperty('month');
  });

  it('keeps the distance between installments', () => {
    const third = saved();
    third.installment = { groupId: 'g', number: 3, total: 3 };
    third.month = 5;
    const result = ok(cardFrom({ id: 'r1', date: '2026-11-20T12:00' }, repositories({ card: third }), true));
    expect(result).toMatchObject({ month: 2, year: 2027 });
  });

  it.each(['bad', '2026-13-45T12:00'])('returns errors instead of throwing for the date %s', (date) => {
    let result: any;
    expect(() => { result = cardFrom({ ...purchase, date, value: -50 }, repositories()); }).not.toThrow();
    expect(result.success).toBe(false);
  });
});

describe('recurrent values from the assistant', () => {
  it.each([
    ['card purchase', { cardId: 'card' }, -50, 50, RegistryType.CREDIT_RECURRENT],
    ['card refund', { cardId: 'card' }, 50, -50, RegistryType.CREDIT_RECURRENT],
    ['account expense', { accountId: 'acc' }, -50, -50, RegistryType.ACCOUNT_RECURRENT],
    ['account income', { accountId: 'acc' }, 50, 50, RegistryType.ACCOUNT_RECURRENT],
  ])('uses one sign rule on create and update: %s', (_, source, signed, stored, type) => {
    const created = ok(recurrentFrom({ ...recurrence, ...source, value: signed }, repositories()));
    expect(created).toMatchObject({ value: stored, type });
    expect(toSignedValue(created)).toBe(signed);
    created.id = 'x';
    const repos = repositories({ recurrent: created });
    expect(ok(recurrentFrom({ id: 'x', value: signed }, repos, true)).value).toBe(stored);
    expect(ok(recurrentFrom({ id: 'x', description: 'y' }, repos, true))).not.toHaveProperty('value');
  });

  it('refuses zero, unknown sources and both sources', () => {
    expect(recurrentFrom({ ...recurrence, cardId: 'card', value: 0 }, repositories()).success).toBe(false);
    expect(String(recurrentFrom({ ...recurrence, cardId: 'nope', value: -5 }, repositories()).errors)).toContain("'nope'");
    expect(recurrentFrom({ ...recurrence, cardId: 'card', accountId: 'acc', value: -5 }, repositories()).success).toBe(false);
  });
});

describe('transfers from the assistant', () => {
  const transfer = { sourceAccountId: 'acc', targetAccountId: 'acc2', description: 'Pix', date: '2026-03-05T12:00' };

  it.each([100, -100])('moves %i from the source to the target', (value) => {
    const [source, target] = ok(transferFrom({ ...transfer, value }, repositories()));
    expect([source.accountId, source.value]).toEqual(['acc', -100]);
    expect([target.accountId, target.value]).toEqual(['acc2', 100]);
  });

  it('refuses zero, missing dates and equal accounts with an errors key', () => {
    expect(TransferTransaction.metadata2.aiToolCreator.required).toContain('date');
    [{ value: 0 }, { value: 5, date: undefined }, { value: 5, targetAccountId: 'acc' }].forEach((change) => {
      const result = transferFrom({ ...transfer, ...change }, repositories());
      expect(result.success).toBe(false);
      expect(result.errors?.length).toBeGreaterThan(0);
    });
    expect(transferFrom({ id: 'x' }, repositories(), true).errors?.length).toBeGreaterThan(0);
  });
});
