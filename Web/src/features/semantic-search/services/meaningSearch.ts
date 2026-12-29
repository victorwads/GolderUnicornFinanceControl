import { blendMeaning, wordMatches, type BlendedMatch, type TextMatch } from '../models/meaningBlend';
import type { RankableDocument } from '../models/types';
import { getSemanticSearch, startSemanticSearch } from './semanticSearchSession';

/** Adds the matches by meaning to the word matches of one part of the candidates. */
export type MeaningBlender = <C extends RankableDocument>(textMatches: TextMatch<C>[], candidates: C[]) => BlendedMatch<C>[];

/**
 * Reads the meaning of the query once, so that a long list can then be ranked in parts.
 * Without a model, or when it is slow or fails, the blender only returns the word matches.
 * @param publicList for lists that are the same for everyone and are always sent whole,
 * such as icons and screens: they are indexed from here.
 */
export async function prepareMeaningSearch(
  domain: string,
  query: string,
  publicList?: RankableDocument[],
): Promise<MeaningBlender> {
  try {
    const engine = getSemanticSearch();
    if (!engine) return wordMatches;
    void startSemanticSearch();
    const collection = engine.collection(domain);
    if (publicList) void collection.sync(publicList.map(({ id, text }) => ({ id, text })));

    const relevanceOf = await collection.prepareQuery(query);
    if (!relevanceOf) return wordMatches;
    return (textMatches, candidates) => blendMeaning(textMatches, candidates, relevanceOf);
  } catch (error) {
    console.warn('Search by meaning failed, using words only', error);
    return wordMatches;
  }
}
