import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ engine: null as unknown }));
vi.mock('./semanticSearchSession', () => ({
  getSemanticSearch: () => session.engine,
  startSemanticSearch: vi.fn(async () => true),
}));

import { prepareMeaningSearch } from './meaningSearch';
import { startSemanticSearch } from './semanticSearchSession';

const candidates = ['uber1', 'uber2', 'enel', 'cinema'].map((id) => ({ id, text: id }));
const [uber1, uber2, enel, cinema] = candidates;
const byWords = [{ item: uber1, score: 0.8 }, { item: uber2, score: 0.8 }];
const textOnly = byWords.map((match) => ({ ...match, textScore: 0.8, matchedBy: 'text' }));
const relevance: Record<string, number> = { uber2: 1, enel: 0.5 };
const sync = vi.fn(async () => undefined);
const prepareQuery = vi.fn(async (): Promise<((id: string) => number) | null> => (id) => relevance[id] ?? 0);

beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { session.engine = null; });

describe('prepareMeaningSearch', () => {
  it('returns the word matches, and starts nothing, while the feature is off', async () => {
    expect((await prepareMeaningSearch('t', 'uber'))(byWords, candidates)).toEqual(textOnly);
    expect(startSemanticSearch).not.toHaveBeenCalled();
  });

  it('adds matches by meaning without changing the scores or the order of word matches', async () => {
    session.engine = { collection: () => ({ prepareQuery, sync }) };
    const result = (await prepareMeaningSearch('t', 'uber'))(byWords, candidates);
    expect(result.slice(0, 2)).toEqual(textOnly);
    expect(result[2]).toMatchObject({ item: enel, textScore: 0, matchedBy: 'meaning' });
    expect(result).toHaveLength(3);
  });

  it('embeds the query once and scores every part on the same scale', async () => {
    session.engine = { collection: () => ({ prepareQuery, sync }) };
    const blend = await prepareMeaningSearch('t', 'luz');
    expect([...blend([], [enel]), ...blend([], [cinema])]).toEqual(blend([], [enel, cinema]));
    expect(prepareQuery).toHaveBeenCalledOnce();
  });

  it.each([
    ['has no answer in time', async () => null],
    ['fails', async () => { throw new Error('worker crashed'); }],
  ])('returns the word matches when the model %s', async (_, failing) => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    session.engine = { collection: () => ({ prepareQuery: failing, sync }) };
    expect((await prepareMeaningSearch('t', 'uber'))(byWords, candidates)).toEqual(textOnly);
  });

  it('indexes from here only the public lists', async () => {
    session.engine = { collection: () => ({ prepareQuery, sync }) };
    await prepareMeaningSearch('accountTransactions', 'uber');
    expect(sync).not.toHaveBeenCalled();
    await prepareMeaningSearch('icons', 'uber', candidates);
    expect(sync).toHaveBeenCalledWith(candidates);
  });
});
