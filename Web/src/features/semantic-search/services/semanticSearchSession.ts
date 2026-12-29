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

/** Everything here stays off until the user accepts the download of the model. */
let engineState: SemanticSearchState | null = null;
/** Engines whose history was already read in this session. */
const historyRead = new WeakSet<SemanticSearch>();
const listeners = new Set<() => void>();

function emit(state: SemanticSearchState | null): void {
  engineState = state;
  listeners.forEach((listener) => listener());
}

export function subscribeToSemanticSearch(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getSemanticSearchState(): SemanticSearchState | null {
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
  engine.subscribe(() => emit(engine.state));
  emit(engine.state);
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
  indexUserData(engine);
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

/** Reads only what is on this device: indexing never downloads history. */
function indexUserData(engine: SemanticSearch): void {
  const { categories, recurrentTransactions, ...repositories } = getRepositories();
  if (!categories.isReady) return;
  const paths = categoryPaths(categories.getCache());
  const toDocuments = (entries: (EntrySource & { categoryId?: string })[]) =>
    entries.map((entry) => entryDocument(entry, entry.categoryId ? paths.get(entry.categoryId) : undefined));

  void engine.collection('categories').sync([...paths].map(([id, text]) => ({ id, text })));
  // A list still loading would look like deletions
  if (recurrentTransactions.isReady) {
    void engine.collection('recurrentTransactions').sync(toDocuments(recurrentTransactions.getCache()));
  }

  const isFirstTime = !historyRead.has(engine);
  historyRead.add(engine);
  for (const name of HISTORY_REPOSITORIES) {
    const collection = engine.collection(name);
    // Entries created or edited since the walk are in the periods held in memory
    if (!isFirstTime) void collection.upsert(toDocuments(repositories[name].getCache()));
    else void indexHistory(repositories[name], collection, toDocuments).catch((error) => {
      historyRead.delete(engine);
      console.warn(`Could not read ${name} to prepare the search`, error);
    });
  }
}

type HistoryRepository = Repositories[(typeof HISTORY_REPOSITORIES)[number]];

async function indexHistory(
  repository: HistoryRepository,
  collection: SemanticCollection,
  toDocuments: (entries: EntrySource[]) => RankableDocument[],
): Promise<void> {
  const documents: RankableDocument[] = [];
  const { complete } = await repository.walkLocal({}, (entries: EntrySource[]) => { documents.push(...toDocuments(entries)); });
  if (complete) await collection.sync(documents);
  else await collection.upsert(documents);
}
