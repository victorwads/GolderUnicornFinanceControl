import type { DocumentModel, Result } from "@models";
import { parseLocalDate } from "@utils/LocalDate";
import type { BlendedMatch } from "@features/semantic-search/models/meaningBlend";
import { prepareMeaningSearch } from "@features/semantic-search/services/meaningSearch";

import type { DateRange } from "@repositories";

import { ALL_TIME } from "../../../data/repositories/coverage";
import { Similarity } from "../utils/stringSimilarity";
import { describeMissing, type Coverage } from "./records";
import { DOWNLOAD_HISTORY } from "./types";

export const DEFAULT_RESULTS = 5;
export const MAX_RESULTS = 20;
/** Over the whole history, otherwise a long one would bring weak matches. */
const MAX_MEANING_RESULTS = 10;

export interface SearchFacets {
  date?: Date;
  /** Signed amount: negative for expenses. */
  value?: number;
  accountId?: string;
  cardId?: string;
  categoryId?: string;
}

export interface SearchParams {
  query?: string;
  from?: string;
  to?: string;
  accountId?: string;
  cardId?: string;
  categoryId?: string;
  minAmount?: number;
  maxAmount?: number;
  direction?: "expense" | "income";
  limit?: number;
}

export interface SearchSource<M extends DocumentModel> {
  domain: string;
  /** Visits the records in parts. Not all of them may be on this device, see Coverage. */
  read: (visit: (items: M[]) => void, range: DateRange) => Promise<Coverage>;
  include?: (item: M) => boolean;
  /** Text the user may remember about the item. */
  text: (item: M) => (string | undefined | null)[];
  toResult: (item: M) => object;
  /** Only the facets listed here can be used as filters. */
  filters?: (keyof SearchFacets)[];
  facets?: (item: M) => SearchFacets;
  /** The category and its subcategories. */
  expandCategory?: (id: string) => string[];
}

interface Candidate<M> {
  id: string;
  text: string;
  item: M;
}

/**
 * The only place that decides how well a text matches, for every domain. Leaves out the
 * candidates without a match. Matches by meaning only appear when the user turned on the
 * local model. The scores do not depend on the other candidates, so parts can be compared.
 */
async function prepareRanking<M>(domain: string, query: string, publicList?: Candidate<M>[]) {
  const words = new Similarity<Candidate<M>>(({ text }) => text);
  const meaning = await prepareMeaningSearch(domain, query, publicList);
  return {
    rank: (candidates: Candidate<M>[]): BlendedMatch<M>[] =>
      meaning.blend(words.rank(query, candidates), candidates).map((match) => ({ ...match, item: match.item.item })),
    isWithoutMeaning: meaning.isWithoutMeaning,
  };
}

/** For the short public lists of the app, always whole. */
export async function rankCandidates<M>(domain: string, query: string, candidates: Candidate<M>[]): Promise<BlendedMatch<M>[]> {
  return (await prepareRanking(domain, query, candidates)).rank(candidates);
}

const FILTER_FACET: Partial<Record<keyof SearchParams, keyof SearchFacets>> = {
  from: "date", to: "date",
  accountId: "accountId", cardId: "cardId", categoryId: "categoryId",
  minAmount: "value", maxAmount: "value", direction: "value",
};

export const searchParameters = {
  query: { type: "string", description: "Words of the name or description. Do not put dates or amounts here, use the filters. Omit it to list by filters only." },
  from: { type: "string", description: "First local day, YYYY-MM-DD. Only for transactions." },
  to: { type: "string", description: "Last local day, inclusive, YYYY-MM-DD. Only for transactions." },
  accountId: { type: "string", description: "Exact account ID." },
  cardId: { type: "string", description: "Exact credit card ID." },
  categoryId: { type: "string", description: "Exact category ID. Includes its subcategories." },
  minAmount: { type: "number", minimum: 0, description: "Lowest amount, ignoring the sign." },
  maxAmount: { type: "number", minimum: 0, description: "Highest amount, ignoring the sign." },
  direction: { type: "string", enum: ["expense", "income"], description: "Keep only expenses (negative) or only income (positive)." },
  limit: { type: "number", minimum: 1, maximum: MAX_RESULTS, description: `Maximum number of results, default ${DEFAULT_RESULTS}.` },
};

export async function searchDomain<M extends DocumentModel>(
  source: SearchSource<M>,
  params: SearchParams
): Promise<Result<object[]>> {
  const filter = buildFilter(source, params);
  if (!filter.success) return filter;

  const { used, matches, range } = filter.result;
  const query = String(params.query ?? "").trim();
  if (!query && !used) {
    return { success: false, errors: "Provide a query or at least one filter." };
  }

  const limit = Math.min(MAX_RESULTS, Math.max(1, Math.round(Number(params.limit) || DEFAULT_RESULTS)));
  const ranking = query ? await prepareRanking<M>(source.domain, query) : null;
  const dateOf = ({ item }: { item: M }) => source.facets?.(item).date?.getTime() || 0;
  const best = (rows: BlendedMatch<M>[], count: number) => rows
    .sort((a, b) => b.score - a.score || dateOf(b) - dateOf(a))
    .slice(0, count);

  // Only the best of each part stay in memory, the history can be long
  let byWords: BlendedMatch<M>[] = [];
  let byMeaning: BlendedMatch<M>[] = [];
  let wordCount = 0;
  let tied = { score: 0, count: 0 };
  let candidateCount = 0;
  const fewCandidates: M[] = [];
  const coverage = await source.read((items) => {
    const candidates = items.filter((item) => (source.include?.(item) ?? true) && matches(item));
    candidateCount += candidates.length;
    if (fewCandidates.length <= DEFAULT_RESULTS) fewCandidates.push(...candidates.slice(0, DEFAULT_RESULTS + 1));

    const rows: BlendedMatch<M>[] = ranking
      ? ranking.rank(candidates.map((item) => ({ id: item.id, text: source.text(item).filter(Boolean).join(" "), item })))
      : candidates.map((item) => ({ item, score: 1, textScore: 1, matchedBy: "text" }));
    const words = rows.filter(({ matchedBy }) => matchedBy === "text");
    wordCount += words.length;
    for (const { textScore } of words) {
      if (textScore > tied.score) tied = { score: textScore, count: 1 };
      else if (textScore === tied.score) tied.count += 1;
    }
    byWords = best([...byWords, ...words], limit);
    byMeaning = best([...byMeaning, ...rows.filter(({ matchedBy }) => matchedBy === "meaning")], MAX_MEANING_RESULTS);
  }, range);

  const unchecked = coverage.complete ? null
    : `Only the history on this device was checked. Not checked: ${describeMissing(coverage)}.`;
  const found = wordCount + byMeaning.length;
  const withoutMeaning = candidateCount > 0 && ranking?.isWithoutMeaning()
    ? ["Without meaning: the search by meaning was not ready, so some or all records were compared by words only. A better match may be missing: never change or delete one of these without asking the user which record it is."]
    : [];
  if (!found && unchecked) {
    return {
      success: false,
      errors: `${unchecked} Do not say that the record does not exist. Tell the user which period was not checked and offer to narrow the period or to download the missing history with ${DOWNLOAD_HISTORY}.`,
    };
  }

  // With few records it is more useful to show them than to say that nothing was found
  if (query && !found && candidateCount > 0 && candidateCount <= DEFAULT_RESULTS) {
    return {
      success: true,
      result: fewCandidates.map(source.toResult),
      notice: [`Nothing matches "${query}". These are all the available records; use one only if it is clearly what the user meant, otherwise ask.`, ...withoutMeaning].join(" "),
    };
  }

  const shown = best([...byWords, ...byMeaning], limit);
  const shownByMeaning = shown.filter(({ matchedBy }) => matchedBy === "meaning").map(({ item }) => item.id);
  const notices = [
    ...withoutMeaning,
    ...(unchecked ? [`${unchecked} There may be other matches there: say so, and offer ${DOWNLOAD_HISTORY} if it matters.`] : []),
    ...(found > limit ? [`Showing ${limit} of ${unchecked ? "at least " : ""}${found} matches. Use filters or a higher limit to see the others.`] : []),
    // Counted by the words alone, so that a match by meaning never hides an ambiguity
    ...(query && tied.count > 1 ? [`Ambiguous: ${tied.count} records match the query equally well, most recent first. Before changing or deleting one, narrow it with filters or ask the user which one.`] : []),
    ...(shownByMeaning.length ? [`Found by similar meaning, not by the words: ${shownByMeaning.join(", ")}. Never change or delete one of these without asking the user which record it is.`] : []),
  ];

  return {
    success: true,
    result: shown.map(({ item }) => source.toResult(item)),
    ...(notices.length ? { notice: notices.join(" ") } : {}),
  };
}

function buildFilter<M extends DocumentModel>(
  { domain, filters = [], facets, expandCategory }: SearchSource<M>,
  params: SearchParams
): Result<{ used: boolean; matches: (item: M) => boolean; range: DateRange }> {
  const used = (Object.keys(FILTER_FACET) as (keyof SearchParams)[]).filter((name) => params[name] !== undefined && params[name] !== null);
  const unsupported = used.filter((name) => !filters.includes(FILTER_FACET[name]!));
  if (unsupported.length) {
    return { success: false, errors: `Filters not available for '${domain}': ${unsupported.join(", ")}.` };
  }

  const errors: string[] = [];
  const day = (name: "from" | "to") => {
    if (!used.includes(name)) return undefined;
    const date = parseLocalDate(String(params[name]).slice(0, 10));
    if (!date) errors.push(`Invalid date in '${name}', use YYYY-MM-DD.`);
    return date;
  };
  const amount = (name: "minAmount" | "maxAmount") => {
    if (!used.includes(name)) return undefined;
    const value = Number(params[name]);
    if (!Number.isFinite(value)) errors.push(`Invalid number in '${name}'.`);
    return Math.abs(value);
  };
  const from = day("from");
  const to = day("to");
  to?.setHours(23, 59, 59, 999);
  const [min, max] = [amount("minAmount"), amount("maxAmount")];
  if (from && to && from > to) errors.push("'from' must not be after 'to'.");
  if (min !== undefined && max !== undefined && min > max) errors.push("'minAmount' must not be greater than 'maxAmount'.");
  if (params.direction && !["expense", "income"].includes(params.direction)) errors.push("'direction' must be expense or income.");
  if (errors.length) return { success: false, errors };
  if (!used.length || !facets) return { success: true, result: { used: false, matches: () => true, range: ALL_TIME } };

  const categories = params.categoryId ? expandCategory?.(params.categoryId) ?? [params.categoryId] : undefined;
  return {
    success: true,
    result: {
      used: true,
      range: { start: from ?? ALL_TIME.start, end: to ?? ALL_TIME.end },
      matches: (item) => {
        const { date, value = 0, accountId, cardId, categoryId } = facets(item);
        return (!from || (!!date && date >= from))
          && (!to || (!!date && date <= to))
          && (!params.accountId || accountId === params.accountId)
          && (!params.cardId || cardId === params.cardId)
          && (!categories || (!!categoryId && categories.includes(categoryId)))
          && (min === undefined || Math.abs(value) >= min)
          && (max === undefined || Math.abs(value) <= max)
          && (!params.direction || (params.direction === "expense" ? value < 0 : value > 0));
      },
    },
  };
}
