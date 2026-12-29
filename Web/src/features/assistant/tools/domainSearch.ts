import type { DocumentModel, Result } from "@models";
import { parseLocalDate } from "@utils/LocalDate";

import { Similarity } from "../utils/stringSimilarity";

export const DEFAULT_RESULTS = 5;
export const MAX_RESULTS = 20;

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
  items: M[];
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
 * The only place that decides how well a text matches, for every domain.
 * Hybrid search plugs in here: it receives candidates that already passed the exact
 * filters and returns scores from 0 to 1, leaving out the ones without a match.
 */
export async function rankCandidates<M>(
  _domain: string,
  query: string,
  candidates: Candidate<M>[]
): Promise<{ item: M; score: number }[]> {
  return new Similarity<Candidate<M>>(({ text }) => text)
    .rank(query, candidates)
    .map(({ item: { item }, score }) => ({ item, score }));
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

  const query = String(params.query ?? "").trim();
  const candidates = source.items.filter(filter.result.matches);
  if (!query && !filter.result.used) {
    return { success: false, errors: "Provide a query or at least one filter." };
  }

  const ranked = query
    ? await rankCandidates(source.domain, query, candidates.map((item) => ({
        id: item.id,
        text: source.text(item).filter(Boolean).join(" "),
        item,
      })))
    : candidates.map((item) => ({ item, score: 1 }));

  // With few records it is more useful to show them than to say that nothing was found
  if (query && !ranked.length && candidates.length > 0 && candidates.length <= DEFAULT_RESULTS) {
    return {
      success: true,
      result: candidates.map(source.toResult),
      notice: `Nothing matches "${query}". These are all the available records; use one only if it is clearly what the user meant, otherwise ask.`,
    };
  }

  const dateOf = ({ item }: { item: M }) => source.facets?.(item).date?.getTime() || 0;
  ranked.sort((a, b) => b.score - a.score || dateOf(b) - dateOf(a));

  const limit = Math.min(MAX_RESULTS, Math.max(1, Math.round(Number(params.limit) || DEFAULT_RESULTS)));
  const tied = query ? ranked.filter(({ score }) => score === ranked[0].score).length : 0;
  const notices = [
    ...(ranked.length > limit ? [`Showing ${limit} of ${ranked.length} matches. Use filters or a higher limit to see the others.`] : []),
    ...(tied > 1 ? [`Ambiguous: ${tied} records match the query equally well, most recent first. Before changing or deleting one, narrow it with filters or ask the user which one.`] : []),
  ];

  return {
    success: true,
    result: ranked.slice(0, limit).map(({ item }) => source.toResult(item)),
    ...(notices.length ? { notice: notices.join(" ") } : {}),
  };
}

function buildFilter<M extends DocumentModel>(
  { domain, filters = [], facets, expandCategory }: SearchSource<M>,
  params: SearchParams
): Result<{ used: boolean; matches: (item: M) => boolean }> {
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
  if (!used.length || !facets) return { success: true, result: { used: false, matches: () => true } };

  const categories = params.categoryId ? expandCategory?.(params.categoryId) ?? [params.categoryId] : undefined;
  return {
    success: true,
    result: {
      used: true,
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
