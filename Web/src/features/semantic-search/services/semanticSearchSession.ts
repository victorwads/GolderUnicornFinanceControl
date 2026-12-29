import { getCurrentUser } from '@configs';
import getRepositories, { CryptoPassRepository, getCurrentRepositoryUserId, type Repositories } from '@repositories';

import { categoryPaths, entryDocument, type EntrySource } from '../models/financeDocuments';
import type { RankableDocument, SemanticSearchState } from '../models/types';
import { deleteDownloadedModel } from './modelCache';
import { clearSemanticSearch, getActiveSemanticSearch, SemanticSearch, type SemanticCollection } from './semanticSearch';
import { semanticSearchPreferences as preferences } from './semanticSearchPreferences';
import { canRunModel } from './webGpu';
import { WorkerEmbedder } from './workerEmbedder';

const HISTORY_REPOSITORIES = ['accountTransactions', 'creditCardsTransactions'] as const;
/** Changes are asked from a little before the last read, in case the device clock is ahead. */
const CLOCK_MARGIN_MS = 5 * 60_000;

export interface SemanticSearchSessionState extends SemanticSearchState {
  /** The records are still being read, so the totals are not the final ones. */
  isReading: boolean;
}

/** Everything here stays off until the user accepts the download of the model. */
let engineState: SemanticSearchSessionState | null = null;
/** Engines whose records were already read once. */
const prepared = new WeakSet<SemanticSearch>();
/** Collections of history that were already read, and from when on to ask for changes. */
const historyReadAt = new WeakMap<SemanticCollection, Date>();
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

async function readUserData(engine: SemanticSearch): Promise<void> {
  try {
    await indexUserData(engine);
  } catch (error) {
    console.warn('Could not read the records to prepare the search', error);
  }
  prepared.add(engine);
  if (getActiveSemanticSearch(engine.userId) === engine) emit(engine);
}

/** Reads only what is on this device: indexing never downloads history. */
async function indexUserData(engine: SemanticSearch): Promise<void> {
  const { categories, recurrentTransactions, ...repositories } = getRepositories();
  // Right after the user accepts, these small lists may not be loaded yet
  await Promise.all([categories.waitUntilReady(), recurrentTransactions.waitUntilReady()]);
  if (getActiveSemanticSearch(engine.userId) !== engine) return;

  const paths = categoryPaths(categories.getCache());
  const toDocuments = (entries: (EntrySource & { categoryId?: string })[]) =>
    entries.map((entry) => entryDocument(entry, entry.categoryId ? paths.get(entry.categoryId) : undefined));

  void engine.collection('categories').sync([...paths].map(([id, text]) => ({ id, text })));
  void engine.collection('recurrentTransactions').sync(toDocuments(recurrentTransactions.getCache()));

  await Promise.all(HISTORY_REPOSITORIES.map(async (name) => {
    const collection = engine.collection(name);
    const since = historyReadAt.get(collection);
    historyReadAt.set(collection, new Date(Date.now() - CLOCK_MARGIN_MS));
    try {
      if (since) await indexChanges(repositories[name], since, collection, toDocuments);
      else await indexHistory(repositories[name], collection, toDocuments);
    } catch (error) {
      if (since) historyReadAt.set(collection, since);
      else historyReadAt.delete(collection);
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
): Promise<void> {
  const documents: RankableDocument[] = [];
  const { complete } = await repository.walkLocal({}, (entries: EntrySource[]) => { documents.push(...toDocuments(entries)); });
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
