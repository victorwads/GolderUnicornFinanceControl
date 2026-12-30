import { describe, expect, it } from 'vitest';
import { categoryPaths, entryDocument } from './financeDocuments';

describe('finance documents', () => {
  it.each([
    ['Loja 1234', 'Loja'],
    ['Rifa 2026 parcela 3/12', 'Rifa parcela'],
    ['Maria 12/10/2026 R$ 1.234,50', 'Maria R$'],
    ['Rua 99 - centro', 'Rua 99 - centro'],
    ['Plano 200GB', 'Plano 200GB'],
  ])('%s -> %s', (description, text) => {
    expect(entryDocument({ id: 'x', description })).toEqual({ id: 'x', text });
  });

  it('adds the category with its parent, the kind of merchant and the note', () => {
    const paths = categoryPaths([{ id: 'home', name: 'Moradia' }, { id: 'power', name: 'Luz', parentId: 'home' }, { id: 'lost', name: 'Só', parentId: 'gone' }]);
    expect(paths.get('lost')).toBe('Só');
    expect(entryDocument({ id: 'x', description: 'ENEL', observation: 'atrasada' }, paths.get('power')).text)
      .toBe('ENEL | Moradia > Luz | luz, energia, energia eletrica, eletricidade | atrasada');
  });
});
