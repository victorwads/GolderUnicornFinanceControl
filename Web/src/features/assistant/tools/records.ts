import type { DocumentModel } from "@models";
import type { BaseRepository, DateRange, LoadResult, RepoName, Repositories, WalkOptions, WalkVisitor } from "@repositories";

import { ALL_TIME, FIRST_DATE, LAST_DATE } from "../../../data/repositories/coverage";
import { toDateInputValue } from "@utils/LocalDate";
import { createLogger } from "@utils/logger";

const logger = createLogger("assistant");

/** What was really read. A collection of entries may have periods that were never downloaded. */
export interface Coverage {
  complete: boolean;
  missing: DateRange[];
}

export type FoundRecord<M> =
  | { status: "found"; item: M }
  | { status: "missing" }
  /** It is not on this device and could not be asked to the server, so it may exist. */
  | { status: "unknown" };

/** Collections read by period, too large to be in memory. The others are small and always whole. */
interface HistoryRepository<M> {
  walk(options: WalkOptions, visit: WalkVisitor<M>): Promise<LoadResult>;
  walkLocal(options: WalkOptions, visit: WalkVisitor<M>): Promise<LoadResult>;
  loadById(id: string): Promise<M | undefined>;
}

const COMPLETE: Coverage = { complete: true, missing: [] };

function getHistory<M>(repositories: Repositories, name: RepoName): HistoryRepository<M> | null {
  const repository = repositories[name] as unknown as Partial<HistoryRepository<M>>;
  return typeof repository.walkLocal === "function" ? repository as HistoryRepository<M> : null;
}

/**
 * The only access of the assistant tools to stored records. Visits them in parts, only with what is
 * on this device: downloading costs reads and needs the person's acceptance, see downloadHistory().
 * A failure in the middle is not the end of the list: it returns as incomplete.
 */
export async function readRecords<M extends DocumentModel>(
  repositories: Repositories,
  name: RepoName,
  visit: (items: M[]) => void,
  range: DateRange = ALL_TIME
): Promise<Coverage> {
  const history = getHistory<M>(repositories, name);
  if (!history) {
    visit((await whenReady<M>(repositories, name)).getCache());
    return COMPLETE;
  }

  try {
    const { complete, missing } = await history.walkLocal({ range }, (items) => { visit(items); });
    return { complete, missing };
  } catch (error) {
    logger.error("readRecords:error", { name, error });
    return { complete: false, missing: [range] };
  }
}

export async function findRecord<M extends DocumentModel>(
  repositories: Repositories,
  name: RepoName,
  id: string
): Promise<FoundRecord<M>> {
  const history = getHistory<M>(repositories, name);
  try {
    const item = history ? await history.loadById(id) : (await whenReady<M>(repositories, name)).getLocalById(id);
    return item && !item._deletedAt ? { status: "found", item } : { status: "missing" };
  } catch (error) {
    logger.error("findRecord:error", { name, id, error });
    return { status: "unknown" };
  }
}

/** Only after the person accepted it. */
export async function downloadHistory(
  repositories: Repositories, name: RepoName, range: DateRange, signal?: AbortSignal
): Promise<Coverage> {
  const history = getHistory(repositories, name);
  if (!history) return COMPLETE;
  try {
    const { complete, missing } = await history.walk({ range, signal }, () => {});
    return { complete, missing };
  } catch (error) {
    logger.error("downloadHistory:error", { name, error });
    return { complete: false, missing: [range] };
  }
}

/** Text for the model, with the days that were not checked. */
export function describeMissing({ missing }: Coverage): string {
  if (!missing.length) return "some records without a date";
  return missing.map(({ start, end }) => {
    const from = start <= FIRST_DATE ? "the beginning" : toDateInputValue(start);
    const to = end >= LAST_DATE ? "today" : toDateInputValue(end);
    return `from ${from} to ${to}`;
  }).join(", ");
}

async function whenReady<M extends DocumentModel>(repositories: Repositories, name: RepoName): Promise<BaseRepository<M>> {
  const repository = repositories[name] as unknown as BaseRepository<M>;
  await repository.waitUntilReady();
  return repository;
}
