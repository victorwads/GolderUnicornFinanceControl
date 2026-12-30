import { describe, expect, it } from 'vitest';
import { merchantTokens } from './normalizeDescription';

describe('merchantTokens', () => {
  it.each([
    ['IFD*BURGER KING 0123 PARC 02/10 SAO PAULO BR', 'ifood burger king'],
    ['COMPRA CARTAO 14/03/2026 18:41 Padaria Pão Quente', 'padaria pao quente'],
    ['PAG*Hortifruti LJ 0045', 'hortifruti'],
    ['MP *QUIOSQUE', 'quiosque'],
    ['LOJAS RENNER FL 08 3 de 12', 'lojas renner'],
    ['99 *POP', 'ninetynine'],
    ['99Food pedido 8821', 'ninetyninefood pedido'],
    ['C&A MODAS', 'cea modas'],
    ['CAFÉ  D’ÁVILA', 'cafe davila'],
  ])('reduces %s to %s', (description, expected) => {
    expect(merchantTokens(description).join(' ')).toBe(expected);
  });

  it.each(['PAGAMENTO FATURA CARTAO', 'TED 341 0982 12345-6', 'transferência', '   ', ''])('finds no merchant in "%s"', (description) => {
    expect(merchantTokens(description)).toEqual([]);
  });
});
