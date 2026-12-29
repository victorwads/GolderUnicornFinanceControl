import { describe, expect, it } from 'vitest';
import { parseOfx } from '@features/tabs/timeline/ofxParser';
import { findPurchaseSign, getCardEntryKinds, toCardValue } from './ofxCardEntries';
import { toImportEntries } from './timelineImportIdentity';

type Line = [amount: number, type: string, memo: string];
const read = (lines: Line[], sign?: 'negative' | 'positive') => {
  const file = lines.map(([amount, type, memo], index) => (
    `<STMTTRN>\n${type && `<TRNTYPE>${type}\n`}<DTPOSTED>202603${10 + index}\n<TRNAMT>${amount}\n<MEMO>${memo}\n</STMTTRN>`
  )).join('\n');
  const entries = toImportEntries(parseOfx(`<OFX>\n${file}\n</OFX>`));
  const found = findPurchaseSign(entries.map(({ transaction }) => transaction));
  const kinds = getCardEntryKinds(entries, sign ?? found);
  return { found, kinds: entries.map(({ previewId }) => kinds.get(previewId)), total: entries.reduce((sum, { previewId, transaction }) => {
    const kind = kinds.get(previewId)!;
    return kind === 'purchase' || kind === 'credit' ? sum + toCardValue(transaction.amount, kind) : sum;
  }, 0) };
};
const invert = (lines: Line[]) => lines.map(([amount, ...rest]): Line => [-amount, ...rest]);
const unsigned = (lines: Line[]) => lines.map(([amount, ...rest]): Line => [Math.abs(amount), ...rest]);

describe('credits of a card file', () => {
  const typed: Line[] = [[-100, 'DEBIT', 'Mercado'], [800, 'PAYMENT', 'Pagamento recebido'], [30, 'CREDIT', 'Estorno Loja']];
  const untyped: Line[] = typed.map(([amount, , memo]) => [amount, '', memo]);
  const expected = { kinds: ['purchase', 'payment', 'credit'], total: 70 };

  it.each<[string, Line[], string]>([
    ['negative purchases', typed, 'negative'],
    ['positive purchases', invert(typed), 'positive'],
    ['no sign, only types', unsigned(typed), 'byType'],
    ['no types, negative purchases', untyped, 'negative'],
    ['no types, positive purchases', invert(untyped), 'positive'],
  ])('are told apart with %s', (_, lines, sign) => {
    expect(read(lines)).toEqual({ found: sign, ...expected });
  });

  it.each<[string, Line[], string, string]>([
    ['only purchases, negative', [[-10, 'DEBIT', 'A'], [-20, 'DEBIT', 'B']], 'negative', 'purchase'],
    ['only purchases, positive', [[10, 'DEBIT', 'A'], [20, 'DEBIT', 'B']], 'positive', 'purchase'],
    ['only purchases, without types', [[-10, '', 'A'], [-20, 'OTHER', 'B']], 'negative', 'purchase'],
    ['only credits, positive', [[10, 'CREDIT', 'A'], [20, 'CREDIT', 'B']], 'negative', 'credit'],
    ['only credits, negative', [[-10, 'CREDIT', 'A'], [-20, 'CREDIT', 'B']], 'positive', 'credit'],
    ['only positive, without types', [[10, '', 'A'], [20, '', 'B']], 'unknown', 'unknown'],
    ['one of each, without types', [[10, '', 'A'], [-20, '', 'B']], 'unknown', 'unknown'],
  ])('%s', (_, lines, sign, kind) => {
    expect(read(lines)).toMatchObject({ found: sign, kinds: [kind, kind] });
  });

  it('uses the most common sign when the bank gives the same type to everything', () => {
    const lines: Line[] = [[-10, 'OTHER', 'A'], [-20, 'OTHER', 'B'], [-5, 'OTHER', 'C'], [7, 'OTHER', 'D']];
    expect(read(lines).kinds).toEqual(['purchase', 'purchase', 'purchase', 'credit']);
    expect(read(invert(lines)).kinds).toEqual(['purchase', 'purchase', 'purchase', 'credit']);
    const same = lines.map(([amount, , memo]): Line => [amount, 'DEBIT', memo]);
    expect(read(same).kinds).toEqual(['purchase', 'purchase', 'purchase', 'credit']);
  });

  it('does not take as a payment a bill paid with the card, nor a refund that mentions one', () => {
    const lines: Line[] = [
      [-90, 'DEBIT', 'PAGAMENTO FATURA VIVO'], [-50, 'PAYMENT', 'Livraria'], [-20, 'DEBIT', 'PAG*JOAO'],
      [900, 'CREDIT', 'PGTO DEBITO AUTOMATICO'], [90, 'CREDIT', 'Estorno pagamento Vivo'],
    ];
    const kinds = ['purchase', 'purchase', 'purchase', 'payment', 'credit'];
    expect(read(lines)).toMatchObject({ found: 'negative', kinds });
    expect(read(invert(lines))).toMatchObject({ found: 'positive', kinds });
  });

  it('follows the choice of the person, and even so a payment is never a purchase', () => {
    const lines: Line[] = [[10, '', 'A'], [-20, '', 'B'], [800, '', 'Pagamento efetuado'], [-800, '', 'Pagto recebido - obrigado']];
    expect(read(lines, 'negative').kinds).toEqual(['credit', 'purchase', 'payment', 'payment']);
    expect(read(lines, 'positive').kinds).toEqual(['purchase', 'credit', 'payment', 'payment']);
  });
});
