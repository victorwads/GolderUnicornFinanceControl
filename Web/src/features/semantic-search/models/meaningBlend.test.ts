import { describe, expect, it } from 'vitest';
import { blendMeaning } from './meaningBlend';

const [enel, fee, bill] = ['enel', 'fee', 'bill'].map((id) => ({ id }));
const candidates = [fee, enel, bill];
const ids = (rows: { item: { id: string } }[]) => rows.map(({ item }) => item.id);

describe('blendMeaning', () => {
  it('puts a match by meaning ahead of a record that shares half of the words', () => {
    // "conta de luz": the bank fee only has "conta", and ENEL is the electricity company
    expect(ids(blendMeaning([{ item: fee, score: 0.5 }], candidates, (id) => (id === 'enel' ? 0.2 : 0)))).toEqual(['enel', 'fee']);
  });

  it('never puts it ahead of a record with all the words', () => {
    expect(ids(blendMeaning([{ item: bill, score: 1 }], candidates, (id) => (id === 'enel' ? 1 : 0)))).toEqual(['bill', 'enel']);
  });

  it('returns nothing when nothing is related', () => {
    expect(blendMeaning([], candidates, () => 0)).toEqual([]);
  });
});
