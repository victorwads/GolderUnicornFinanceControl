import { describe, expect, it } from 'vitest';
import { CategorySuggestionEngine } from './CategorySuggestionEngine';
import type { CategorizedEntry, CategoryInfo } from './types';

const food: CategoryInfo = { id: 'x1', name: 'Alimentação' };
const eatingOut: CategoryInfo = { id: 'x2', name: 'Restaurantes', parentId: 'x1' };
const market: CategoryInfo = { id: 'x3', name: 'Mercado', parentId: 'x1' };
const shopping: CategoryInfo = { id: 'x4', name: 'Compras' };
const outings: CategoryInfo = { id: 'x5', name: 'Rolês' };
const categories = [food, eatingOut, market, shopping, outings];

let nextId = 0;
function past(description: string, category: CategoryInfo, extra: Partial<CategorizedEntry> = {}): CategorizedEntry {
  nextId += 1;
  return { id: 'e' + nextId, description, categoryId: category.id, date: new Date(2026, 0, nextId), ...extra };
}
function engineWith(history: CategorizedEntry[] = [], list = categories) {
  return new CategorySuggestionEngine({ categories: list, history });
}

describe('merchant rules', () => {
  it('maps a merchant to the user category by name, whatever its id is', () => {
    expect(engineWith().suggest({ description: 'IFD*PIZZARIA NAPOLI' })).toMatchObject({
      categoryId: eatingOut.id, shouldAutoFill: true, reasonCodes: ['merchant_rule'],
    });
  });

  it('uses the broader category when the user has no specific one', () => {
    expect(engineWith([], [food, shopping]).suggest({ description: 'IFOOD' })?.categoryId).toBe(food.id);
  });

  it('suggests nothing when no category has that meaning', () => {
    expect(engineWith([], [shopping]).suggest({ description: 'IFOOD' })).toBeNull();
  });

  it('tells equal names apart by their parent', () => {
    const list: CategoryInfo[] = [
      { id: 'home', name: 'Casa' }, { id: 'homeFix', name: 'Manutenção', parentId: 'home' },
      { id: 'car', name: 'Carro' }, { id: 'carFix', name: 'Manutenção', parentId: 'car' },
    ];
    expect(engineWith([], list).suggest({ description: 'BORRACHARIA CENTRAL' })?.categoryId).toBe('carFix');
    expect(engineWith([], list).suggest({ description: 'eletricista' })?.categoryId).toBe('homeFix');
  });

  it('does not choose between two categories with the same name', () => {
    const twins: CategoryInfo[] = [{ id: 'a', name: 'Mercado' }, { id: 'b', name: 'Mercado' }];
    const suggestion = engineWith([], twins).suggest({ description: 'CARREFOUR' });
    expect(suggestion?.shouldAutoFill).toBe(false);
    expect(suggestion?.topCandidates).toHaveLength(2);
  });

  it('prefers the longer phrase and never fills from a shop that sells everything', () => {
    expect(engineWith().suggest({ description: 'MERCADO LIVRE' })).toMatchObject({ categoryId: shopping.id, shouldAutoFill: false });
  });

  it('only hints when a bank transfer may name a person', () => {
    const list = [{ id: 'power', name: 'Luz' }];
    expect(engineWith([], list).suggest({ description: 'PIX MARIA DA LUZ' })?.shouldAutoFill).toBe(false);
    expect(engineWith([], list).suggest({ description: 'Conta de luz' })?.shouldAutoFill).toBe(true);
  });

  it('never fills for a new bank transfer recipient, however much evidence there is', async () => {
    const semanticScorer = { score: async () => new Map([[eatingOut.id, 1]]) };
    const engine = new CategorySuggestionEngine({ categories, history: [], semanticScorer });
    const unknown = await engine.suggestWithSemantics({ description: 'PIX PIZZARIA DO JOAO' });
    expect(unknown).toMatchObject({ categoryId: eatingOut.id, shouldAutoFill: false });
    expect(unknown!.confidence).toBeGreaterThan(0.75);

    const similar = engineWith([past('TED ANA PAULA SOUZA LIMA', outings)]);
    expect(similar.suggest({ description: 'TED ANA PAULA SOUZA' })?.shouldAutoFill).toBe(false);
    expect(similar.suggest({ description: 'TED ANA PAULA SOUZA LIMA' })?.shouldAutoFill).toBe(true);
  });

  it('only hints when the money goes in the wrong direction', () => {
    expect(engineWith().suggest({ description: 'IFOOD', direction: 'income' })?.shouldAutoFill).toBe(false);
  });
});

describe('history', () => {
  it('wins over the merchant rule after a single choice', () => {
    const suggestion = engineWith([past('IFOOD *BURGER 14/02', outings)]).suggest({ description: 'IFOOD *BURGER 20/03' });
    expect(suggestion).toMatchObject({ categoryId: outings.id, shouldAutoFill: true });
    expect(suggestion?.reasonCodes[0]).toBe('user_history');
  });

  it('follows two recent corrections over a long wrong history', () => {
    const old = Array.from({ length: 10 }, () => past('LOJA XPTO', shopping));
    const one = engineWith([...old, past('LOJA XPTO', outings)]).suggest({ description: 'XPTO' });
    expect(one?.shouldAutoFill).toBe(false);
    const two = engineWith([...old, past('LOJA XPTO', outings), past('LOJA XPTO', outings)]).suggest({ description: 'XPTO' });
    expect(two?.categoryId).toBe(outings.id);
  });

  it('does not fill when the user splits the merchant between categories', () => {
    const history = [past('XPTO', shopping), past('XPTO', outings), past('XPTO', shopping), past('XPTO', outings)];
    const suggestion = engineWith(history).suggest({ description: 'XPTO' });
    expect(suggestion?.shouldAutoFill).toBe(false);
    expect(suggestion?.topCandidates.map(({ categoryId }) => categoryId).sort()).toEqual([shopping.id, outings.id]);
  });

  it('uses the amount to choose between categories of the same payee', () => {
    const history = [past('PIX JOAO LIMA', shopping, { amount: 1500 }), past('PIX JOAO LIMA', outings, { amount: 40 })];
    expect(engineWith(history).suggest({ description: 'PIX JOAO LIMA', amount: 1500 })?.categoryId).toBe(shopping.id);
    expect(engineWith(history).suggest({ description: 'PIX JOAO LIMA', amount: 40 })?.categoryId).toBe(outings.id);
  });

  it('learns where the user files a kind of merchant', () => {
    const history = [past('OUTBACK', outings), past('HABIBS', outings), past('PIZZARIA DO GINO', outings)];
    const suggestion = engineWith(history).suggest({ description: 'SUSHI YAMA' });
    expect(suggestion).toMatchObject({ categoryId: outings.id, reasonCodes: ['learned_rule'] });
  });

  it('finds similar merchants', () => {
    const suggestion = engineWith([past('QUIOSQUE PEDRA AZUL', outings)]).suggest({ description: 'QUIOSQUE PEDRA AZUL MATRIZ' });
    expect(suggestion).toMatchObject({ categoryId: outings.id, reasonCodes: ['similar_history'] });
  });

  it('ignores the transaction being edited', () => {
    const entry = past('XPTO', outings);
    expect(engineWith([entry]).suggest({ description: 'XPTO', transactionId: entry.id })).toBeNull();
  });

  it('uses a decision right after learn()', () => {
    const engine = engineWith();
    expect(engine.suggest({ description: 'XPTO' })).toBeNull();
    engine.learn(past('XPTO', outings));
    expect(engine.suggest({ description: 'XPTO' })?.categoryId).toBe(outings.id);
  });
});

describe('categories that cannot be chosen', () => {
  const deleted = new Date();
  it.each<[string, CategoryInfo[]]>([
    ['deleted', [{ ...outings, _deletedAt: deleted }]],
    ['under a deleted parent', [{ ...food, _deletedAt: deleted }, { ...outings, parentId: food.id }]],
  ])('are ignored when %s', (_, list) => {
    expect(engineWith([past('XPTO', outings)], list).suggest({ description: 'XPTO' })).toBeNull();
  });
});

describe('semantic scorer', () => {
  const scorer = (score: number) => ({ score: async () => new Map([[outings.id, score], ['unknown', 1]]) });

  it('can suggest but not fill on its own', async () => {
    const engine = new CategorySuggestionEngine({ categories, history: [], semanticScorer: scorer(1) });
    expect(await engine.suggestWithSemantics({ description: 'noite fora' })).toMatchObject({
      categoryId: outings.id, shouldAutoFill: false, reasonCodes: ['semantic_match'],
    });
  });

  it('does not override what the user already decided', async () => {
    const engine = new CategorySuggestionEngine({ categories, history: [past('XPTO', shopping)], semanticScorer: scorer(1) });
    expect(await engine.suggestWithSemantics({ description: 'XPTO' })).toMatchObject({ categoryId: shopping.id, shouldAutoFill: true });
  });
});
