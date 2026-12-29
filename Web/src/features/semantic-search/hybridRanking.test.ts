import { describe, expect, it } from 'vitest';
import { rankHybrid, tokenize } from './hybridRanking';

const documents = [
  { id: 'power', text: 'ENEL Distribuição São Paulo' },
  { id: 'market', text: 'Supermercado Pão de Açúcar 1.234,50' },
  { id: 'music', text: 'Spotify Premium' },
];
const vectors: Record<string, Float32Array> = {
  power: new Float32Array([1, 0]),
  market: new Float32Array([0, 1]),
  music: new Float32Array([0.6, 0.8]),
};
const ids = (hits: { id: string }[]) => hits.map((hit) => hit.id);

describe('tokenize', () => {
  it('removes accents and gives equal amounts the same token', () => {
    expect(tokenize('Pão R$ 1.234,50')).toEqual(['pao', 'r', '1234.5']);
    expect(tokenize('1234.5')).toEqual(['1234.5']);
    expect(tokenize('1.234')).toEqual(['1234']);
  });
});

describe('rankHybrid', () => {
  it('matches text without vectors, ignoring accents and small typos', () => {
    expect(ids(rankHybrid({ query: 'acucar', documents }))).toEqual(['market']);
    expect(ids(rankHybrid({ query: 'spotfy', documents }))).toEqual(['music']);
    expect(ids(rankHybrid({ query: '1234,5', documents }))).toEqual(['market']);
  });

  it('returns nothing when no word matches and there is no vector', () => {
    expect(rankHybrid({ query: 'conta de luz', documents })).toEqual([]);
    expect(rankHybrid({ query: '  ', documents })).toEqual([]);
  });

  it('finds by meaning what the text cannot', () => {
    const hits = rankHybrid({
      query: 'conta de luz', documents, queryVector: new Float32Array([1, 0]), vectorOf: (id) => vectors[id],
    });
    expect(hits[0]).toMatchObject({ id: 'power', textScore: 0, vectorScore: 1 });
  });

  it('keeps text matches that have no vector yet', () => {
    const hits = rankHybrid({
      query: 'spotify', documents, queryVector: new Float32Array([1, 0]),
      vectorOf: (id) => (id === 'music' ? undefined : vectors[id]),
    });
    expect(hits.find((hit) => hit.id === 'music')).toMatchObject({ textScore: 1, vectorScore: null });
  });

  it('drops weak cosines unless the text matches', () => {
    const hits = rankHybrid({
      query: 'acucar', documents, queryVector: new Float32Array([1, 0]), vectorOf: (id) => vectors[id], minVectorScore: 0.9,
    });
    expect(ids(hits).sort()).toEqual(['market', 'power']);
  });

  it('ignores vectors of another size and honours the limit', () => {
    const hits = rankHybrid({
      query: 'spotify', documents, queryVector: new Float32Array([1, 0, 0]), vectorOf: (id) => vectors[id],
    });
    expect(hits).toMatchObject([{ id: 'music', vectorScore: null }]);
    expect(rankHybrid({ query: 'spotify enel', documents, limit: 1 })).toHaveLength(1);
  });
});
