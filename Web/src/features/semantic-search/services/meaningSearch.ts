import { getServices } from '@services';

import { blendMeaning, wordMatches, type BlendedMatch, type TextMatch } from '../models/meaningBlend';
import type { RankableDocument } from '../models/types';

/** Adds the matches by meaning to the word matches of one part of the candidates. */
export type MeaningBlender = <C extends RankableDocument>(textMatches: TextMatch<C>[], candidates: C[]) => BlendedMatch<C>[];

export interface MeaningSearch {
  blend: MeaningBlender;
  /**
   * True when the user turned the search by meaning on and, even so, some record was
   * compared by words only. Ask after ranking every part.
   */
  isWithoutMeaning(): boolean;
}

function wordsOnly(isExpected: boolean): MeaningSearch {
  return { blend: wordMatches, isWithoutMeaning: () => isExpected };
}

/** Null while nobody is signed in: there is nothing to search by meaning then. */
function currentService() {
  try {
    return getServices().semanticSearch;
  } catch {
    return null;
  }
}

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
): Promise<MeaningSearch> {
  let isExpected = false;
  try {
    const service = currentService();
    const engine = service?.getSearch();
    if (!service || !engine) return wordsOnly(false);
    isExpected = service.hasMeaning(domain);
    await service.openForSearch(domain);
    const collection = engine.collection(domain);
    if (publicList) void collection.sync(publicList.map(({ id, text }) => ({ id, text })));

    const relevanceOf = await collection.prepareQuery(query);
    if (!relevanceOf) return wordsOnly(isExpected);
    let isMissingSome = false;
    const relevanceOrNone = (id: string) => {
      const relevance = relevanceOf(id);
      if (relevance === undefined) isMissingSome = true;
      return relevance ?? 0;
    };
    return {
      blend: (textMatches, candidates) => blendMeaning(textMatches, candidates, relevanceOrNone),
      isWithoutMeaning: () => isExpected && isMissingSome,
    };
  } catch (error) {
    console.warn('Search by meaning failed, using words only', error);
    return wordsOnly(isExpected);
  }
}
