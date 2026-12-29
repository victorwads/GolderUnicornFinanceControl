import { getCurrentUser } from '@configs';
import getRepositories, { CryptoPassRepository, getCurrentRepositoryUserId, type Repositories } from '@repositories';

import { categoryPaths, entryDocument, type EntrySource } from '../models/financeDocuments';
import type { RankableDocument, SemanticSearchState } from '../models/types';
import { whenIdle } from './idle';
import { deleteDownloadedModel, isModelDownloaded } from './modelCache';
import { clearSemanticSearch, getActiveSemanticSearch, SemanticSearch, type SemanticCollection } from './semanticSearch';
import { semanticSearchPreferences as preferences } from './semanticSearchPreferences';
import { canRunModel } from './webGpu';
import { WorkerEmbedder } from './workerEmbedder';

const HISTORY_REPOSITORIES = ['accountTransactions', 'creditCardsTransactions'] as const;
/** Changes are asked from a little before the last read, in case the device clock is ahead. */
const CLOCK_MARGIN_MS = 5 * 60_000;
const FIRST_SEARCH_WAIT_MS = 5000;
/** The records of the person. Other domains, such as banks, are searched by words only. */
const RECORD_COLLECTIONS: string[] = ['categories', 'recurrentTransactions', ...HISTORY_REPOSITORIES];

export interface SemanticSearchSessionState extends SemanticSearchState {
  /** The records are still being read, so the totals are not the final ones. */
  isReading: boolean;
}

/** Everything here stays off until the user accepts the download of the model. */
let engineState: SemanticSearchSessionState | null = null;
/** Engines whose records were already read once. */
const prepared = new WeakSet<SemanticSearch>();
/** How each collection of history was last read: from when on to ask for changes, and with which category names. */
const historyReads = new WeakMap<SemanticCollection, { at: Date; categories: string }>();
/** The category names of the latest read of each engine. */
const categoriesRead = new WeakMap<SemanticSearch, string>();
const watched = new WeakSet<SemanticSearch>();
/** Reads of one engine take turns, so that an older one never writes over a newer one. */
const reads = new WeakMap<SemanticSearch, Promise<void>>();
/** The wait of the first search of each engine, shared by the searches made meanwhile. */
const firstWaits = new WeakMap<SemanticSearch, Promise<void>>();
const listeners = new Set<() => void>();

function emit(engine: SemanticSearch | null): void {
  engineState = engine && { ...engine.state, isReading: !prepared.has(engine) };
  listeners.forEach((listener) => listener());
}

export function subscribeToSemanticSearch(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getSemanticSearchState(): SemanticSearchSessionState | null {
  return engineState;
}

export const isSemanticSearchAccepted = preferences.isAccepted;

/** The engine of the unlocked user, or null while the feature is off. Never starts a download that was not accepted. */
export function getSemanticSearch(): SemanticSearch | null {
  const userId = getCurrentUser()?.uid;
  const secret = userId ? CryptoPassRepository.getSyncHash(userId) : null;
  if (!preferences.isAccepted() || !userId || !secret || getCurrentRepositoryUserId() !== userId) return null;

  const active = getActiveSemanticSearch(userId);
  if (active) return active;

  const engine = new SemanticSearch({
    userId,
    encryptionSecret: secret.buffer,
    embedder: new WorkerEmbedder(),
    paused: preferences.isPaused(),
  });
  engine.subscribe(() => emit(engine));
  emit(engine);
  return engine;
}

/** Called when the user accepts the download, and again when the user asks to retry after a failure. */
export async function acceptSemanticSearch(): Promise<boolean> {
  if (!await canRunModel()) return false;
  const active = getSemanticSearch();
  if (active?.modelStatus.state === 'failed') active.close();
  preferences.setAccepted(true);
  return startSemanticSearch();
}

/** Opens the accepted model and brings the index up to date. Safe to call many times: a failed model is not tried again. */
export async function startSemanticSearch(): Promise<boolean> {
  const engine = getSemanticSearch();
  if (!engine || engine.modelStatus.state === 'failed') return false;
  void readUserData(engine);
  return engine.loadModel();
}

export function hasMeaning(domain: string): boolean {
  return RECORD_COLLECTIONS.includes(domain);
}

/**
 * Makes sure that the model is opening before a search. The first search of a session
 * waits a little for it, but only when nothing has to be downloaded.
 */
export async function openForSearch(domain: string): Promise<void> {
  const engine = getSemanticSearch();
  if (!engine || engine.modelStatus.state === 'failed') return;
  const isDownloaded = await isModelDownloaded();
  // Trying would fail, and a model that failed stays off for the whole session
  if (!isDownloaded && navigator.onLine === false) return;

  const read = readUserData(engine);
  const loaded = engine.loadModel();
  if (!hasMeaning(domain)) return;
  let wait = firstWaits.get(engine);
  if (!wait) {
    wait = isDownloaded
      ? within(FIRST_SEARCH_WAIT_MS, Promise.all([read, loaded]).then(() => engine.collection(domain).settled()))
      : Promise.resolve();
    firstWaits.set(engine, wait);
  }
  await wait;
}

function within(timeoutMs: number, promise: Promise<unknown>): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    promise.then(done, done);
  });
}

/** Turns the feature off and deletes the model and every vector of this device. */
export async function removeSemanticSearch(): Promise<void> {
  preferences.setAccepted(false);
  preferences.setPaused(false);
  emit(null);
  await clearSemanticSearch();
  await deleteDownloadedModel();
  emit(null);
}

export function setIndexingPaused(paused: boolean): void {
  preferences.setPaused(paused);
  const engine = getSemanticSearch();
  if (paused) engine?.pause();
  else engine?.resume();
}

function readUserData(engine: SemanticSearch): Promise<void> {
  const run = (reads.get(engine) ?? Promise.resolve()).then(async () => {
    try {
      await indexUserData(engine);
    } catch (error) {
      console.warn('Could not read the records to prepare the search', error);
    }
    prepared.add(engine);
    if (getActiveSemanticSearch(engine.userId) === engine) emit(engine);
  });
  reads.set(engine, run);
  return run;
}

/** Changes when a category is created, deleted, renamed or moved. */
function categoryNames(categories: Repositories['categories']): string {
  return JSON.stringify([...categoryPaths(categories.getCache())].sort());
}

/** A renamed category changes the text of its old entries, so they are read again. */
function watchCategories(engine: SemanticSearch, categories: Repositories['categories']): void {
  if (watched.has(engine)) return;
  watched.add(engine);
  const stop = categories.addUpdatedEventListenner(() => {
    if (getActiveSemanticSearch(engine.userId) !== engine) stop();
    else if (categoryNames(categories) !== categoriesRead.get(engine)) void readUserData(engine);
  });
}

/** Reads only what is on this device: indexing never downloads history. */
async function indexUserData(engine: SemanticSearch): Promise<void> {
  const { categories, recurrentTransactions, ...repositories } = getRepositories();
  // Right after the user accepts, these small lists may not be loaded yet
  await Promise.all([categories.waitUntilReady(), recurrentTransactions.waitUntilReady()]);
  if (getActiveSemanticSearch(engine.userId) !== engine) return;

  const paths = categoryPaths(categories.getCache());
  const names = categoryNames(categories);
  categoriesRead.set(engine, names);
  watchCategories(engine, categories);
  const toDocuments = (entries: (EntrySource & { categoryId?: string })[]) =>
    entries.map((entry) => entryDocument(entry, entry.categoryId ? paths.get(entry.categoryId) : undefined));

  void engine.collection('categories').sync([...paths].map(([id, text]) => ({ id, text })));
  void engine.collection('recurrentTransactions').sync(toDocuments(recurrentTransactions.getCache()));

  await Promise.all(HISTORY_REPOSITORIES.map(async (name) => {
    const collection = engine.collection(name);
    const last = historyReads.get(collection);
    const startedAt = new Date(Date.now() - CLOCK_MARGIN_MS);
    try {
      if (last?.categories === names) await indexChanges(repositories[name], last.at, collection, toDocuments);
      // Reading everything again happens while the person uses the app: one part at a time, when idle
      else await indexHistory(repositories[name], collection, toDocuments, last ? whenIdle : undefined);
      historyReads.set(collection, { at: startedAt, categories: names });
    } catch (error) {
      console.warn(`Could not read ${name} to prepare the search`, error);
    }
  }));
}

type HistoryRepository = Repositories[(typeof HISTORY_REPOSITORIES)[number]];

/** Resolves when the records were read; their vectors are created afterwards. */
async function indexHistory(
  repository: HistoryRepository,
  collection: SemanticCollection,
  toDocuments: (entries: EntrySource[]) => RankableDocument[],
  betweenParts?: () => Promise<void>,
): Promise<void> {
  const documents: RankableDocument[] = [];
  const { complete } = await repository.walkLocal({}, async (entries: EntrySource[]) => {
    await betweenParts?.();
    documents.push(...toDocuments(entries));
  });
  if (complete) void collection.sync(documents);
  else void collection.upsert(documents);
}
/** After the first walk, only what was created, edited or deleted since then. */
async function indexChanges(
  repository: HistoryRepository,
  since: Date,
  collection: SemanticCollection,
  toDocuments: (entries: EntrySource[]) => RankableDocument[],
): Promise<void> {
  const { items, deletedIds } = await repository.getChangesSince(since);
  void collection.remove(deletedIds);
  void collection.upsert(toDocuments(items));
}
