import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ engine: null as unknown }));
const openForSearch = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@services', () => ({
  getServices: () => ({
    semanticSearch: {
      getSearch: () => session.engine,
      hasMeaning: (domain: string) => domain !== 'icons' && domain !== 'banks',
      openForSearch,
    },
  }),
}));

import { prepareMeaningSearch } from './meaningSearch';

const candidates = ['uber1', 'uber2', 'enel', 'cinema'].map((id) => ({ id, text: id }));
const [uber1, uber2, enel, cinema] = candidates;
const byWords = [{ item: uber1, score: 0.8 }, { item: uber2, score: 0.8 }];
const textOnly = byWords.map((match) => ({ ...match, textScore: 0.8, matchedBy: 'text' }));
const relevance: Record<string, number> = { uber1: 0, uber2: 1, enel: 0.5, cinema: 0 };
const sync = vi.fn(async () => undefined);
type Relevance = ((id: string) => number | undefined) | null;
const prepareQuery = vi.fn(async (): Promise<Relevance> => (id) => relevance[id]);
const engineWith = (query: () => Promise<Relevance> = prepareQuery) => ({ collection: () => ({ prepareQuery: query, sync }) });

beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { session.engine = null; });

describe('prepareMeaningSearch', () => {
  it('returns the word matches, unmarked, and opens nothing while the feature is off', async () => {
    const meaning = await prepareMeaningSearch('t', 'uber');
    expect(meaning.blend(byWords, candidates)).toEqual(textOnly);
    expect(meaning.isWithoutMeaning()).toBe(false);
    expect(openForSearch).not.toHaveBeenCalled();
  });

  it('adds matches by meaning without changing the scores or the order of word matches', async () => {
    session.engine = engineWith();
    const meaning = await prepareMeaningSearch('t', 'uber');
    const result = meaning.blend(byWords, candidates);
    expect(result.slice(0, 2)).toEqual(textOnly);
    expect(result[2]).toMatchObject({ item: enel, textScore: 0, matchedBy: 'meaning' });
    expect(result).toHaveLength(3);
    expect(meaning.isWithoutMeaning()).toBe(false);
  });

  it('puts a match by meaning ahead of a record that shares half of the words', async () => {
    // "conta de luz": the bank fee only has "conta", and ENEL is the electricity company
    const fee = { id: 'fee', text: 'fee' };
    session.engine = engineWith(async () => (id) => (id === 'enel' ? 0.2 : 0));
    const { blend } = await prepareMeaningSearch('t', 'conta de luz');
    expect(blend([{ item: fee, score: 0.5 }], [fee, enel]).map(({ item }) => item.id)).toEqual(['enel', 'fee']);
  });

  it('embeds the query once and scores every part on the same scale', async () => {
    session.engine = engineWith();
    const { blend } = await prepareMeaningSearch('t', 'luz');
    expect([...blend([], [enel]), ...blend([], [cinema])]).toEqual(blend([], [enel, cinema]));
    expect(prepareQuery).toHaveBeenCalledOnce();
  });

  it.each([
    ['has no answer in time', async () => null],
    ['fails', async () => { throw new Error('worker crashed'); }],
  ])('marks the word matches when the model %s', async (_, failing) => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    session.engine = engineWith(failing);
    const meaning = await prepareMeaningSearch('t', 'uber');
    expect(meaning.blend(byWords, candidates)).toEqual(textOnly);
    expect(meaning.isWithoutMeaning()).toBe(true);
  });

  it('marks the search when a record was compared by words only', async () => {
    session.engine = engineWith();
    const meaning = await prepareMeaningSearch('t', 'luz');
    meaning.blend([], [enel, { id: 'new', text: 'new' }]);
    expect(meaning.isWithoutMeaning()).toBe(true);
  });

  it('never marks domains that have no meaning to search', async () => {
    session.engine = engineWith(async () => null);
    expect((await prepareMeaningSearch('banks', 'nu')).isWithoutMeaning()).toBe(false);
  });

  it('indexes from here only the public lists', async () => {
    session.engine = engineWith();
    await prepareMeaningSearch('accountTransactions', 'uber');
    expect(sync).not.toHaveBeenCalled();
    await prepareMeaningSearch('icons', 'uber', candidates);
    expect(sync).toHaveBeenCalledWith(candidates);
  });
});
