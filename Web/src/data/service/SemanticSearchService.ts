import { getCurrentUser } from '@configs';
import type { Repositories } from '@repositories';

import { categoryPaths, entryDocument, type EntrySource } from '../../features/semantic-search/models/financeDocuments';
import type { RankableDocument, SemanticSearchState } from '../../features/semantic-search/models/types';
import { whenIdle } from '../../features/semantic-search/services/idle';
import { deleteDownloadedModel, isModelDownloaded } from '../../features/semantic-search/services/modelCache';
import { clearSemanticSearch, getActiveSemanticSearch, SemanticSearch, type SemanticCollection } from '../../features/semantic-search/services/semanticSearch';
import { semanticSearchPreferences as preferences } from '../../features/semantic-search/services/semanticSearchPreferences';
import { canRunModel } from '../../features/semantic-search/services/webGpu';
import { WorkerEmbedder } from '../../features/semantic-search/services/workerEmbedder';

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

type Sources = Pick<Repositories, (typeof HISTORY_REPOSITORIES)[number] | 'categories' | 'recurrentTransactions' | 'semanticVectors'>;
type HistoryRepository = Repositories[(typeof HISTORY_REPOSITORIES)[number]];

/** The search by meaning over the records of one user. Off until the user accepts the download of the model. */
export class SemanticSearchService {
  private engineState: SemanticSearchSessionState | null = null;
  /** Engines whose records were already read once. */
  private readonly prepared = new WeakSet<SemanticSearch>();
  /** How each collection of history was last read: from when on to ask for changes, and with which category names. */
  private readonly historyReads = new WeakMap<SemanticCollection, { at: Date; categories: string }>();
  /** The category names of the latest read of each engine. */
  private readonly categoriesRead = new WeakMap<SemanticSearch, string>();
  private readonly watched = new WeakSet<SemanticSearch>();
  /** Reads of one engine take turns, so that an older one never writes over a newer one. */
  private readonly reads = new WeakMap<SemanticSearch, Promise<void>>();
  /** The wait of the first search of each engine, shared by the searches made meanwhile. */
  private readonly firstWaits = new WeakMap<SemanticSearch, Promise<void>>();
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly userId: string,
    private readonly repositories: Sources,
    private readonly isUnlocked: () => boolean,
  ) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getState = (): SemanticSearchSessionState | null => this.engineState;

  isAccepted = (): boolean => preferences.isAccepted();

  /** The engine of the unlocked user, or null while the feature is off. Never starts a download that was not accepted. */
  getSearch(): SemanticSearch | null {
    if (!preferences.isAccepted() || getCurrentUser()?.uid !== this.userId || !this.isUnlocked()) return null;

    const active = getActiveSemanticSearch(this.userId);
    if (active) return active;

    const engine = new SemanticSearch({
      userId: this.userId,
      store: this.repositories.semanticVectors,
      embedder: new WorkerEmbedder(),
      paused: preferences.isPaused(),
    });
    engine.subscribe(() => this.emit(engine));
    this.emit(engine);
    return engine;
  }

  /** Called when the user accepts the download, and again when the user asks to retry after a failure. */
  async accept(): Promise<boolean> {
    if (!await canRunModel()) return false;
    const active = this.getSearch();
    if (active?.modelStatus.state === 'failed') active.close();
    preferences.setAccepted(true);
    return this.start();
  }

  /** Opens the accepted model and brings the index up to date. Safe to call many times: a failed model is not tried again. */
  async start(): Promise<boolean> {
    const engine = this.getSearch();
    if (!engine || engine.modelStatus.state === 'failed') return false;
    void this.readUserData(engine);
    return engine.loadModel();
  }

  hasMeaning(domain: string): boolean {
    return RECORD_COLLECTIONS.includes(domain);
  }

  /**
   * Makes sure that the model is opening before a search. The first search of a session
   * waits a little for it, but only when nothing has to be downloaded.
   */
  async openForSearch(domain: string): Promise<void> {
    const engine = this.getSearch();
    if (!engine || engine.modelStatus.state === 'failed') return;
    const isDownloaded = await isModelDownloaded();
    // Trying would fail, and a model that failed stays off for the whole session
    if (!isDownloaded && navigator.onLine === false) return;

    const read = this.readUserData(engine);
    const loaded = engine.loadModel();
    if (!this.hasMeaning(domain)) return;
    let wait = this.firstWaits.get(engine);
    if (!wait) {
      wait = isDownloaded
        ? within(FIRST_SEARCH_WAIT_MS, Promise.all([read, loaded]).then(() => engine.collection(domain).settled()))
        : Promise.resolve();
      this.firstWaits.set(engine, wait);
    }
    await wait;
  }

  /** Turns the feature off and deletes the model and every vector of this device. */
  async remove(): Promise<void> {
    preferences.setAccepted(false);
    preferences.setPaused(false);
    this.emit(null);
    await clearSemanticSearch();
    await deleteDownloadedModel();
    this.emit(null);
  }

  setPaused(paused: boolean): void {
    preferences.setPaused(paused);
    const engine = this.getSearch();
    if (paused) engine?.pause();
    else engine?.resume();
  }

  private emit(engine: SemanticSearch | null): void {
    this.engineState = engine && { ...engine.state, isReading: !this.prepared.has(engine) };
    this.listeners.forEach((listener) => listener());
  }

  private readUserData(engine: SemanticSearch): Promise<void> {
    const run = (this.reads.get(engine) ?? Promise.resolve()).then(async () => {
      try {
        await this.indexUserData(engine);
      } catch (error) {
        console.warn('Could not read the records to prepare the search', error);
      }
      this.prepared.add(engine);
      if (getActiveSemanticSearch(engine.userId) === engine) this.emit(engine);
    });
    this.reads.set(engine, run);
    return run;
  }

  /** A renamed category changes the text of its old entries, so they are read again. */
  private watchCategories(engine: SemanticSearch): void {
    if (this.watched.has(engine)) return;
    this.watched.add(engine);
    const { categories } = this.repositories;
    const stop = categories.addUpdatedEventListenner(() => {
      if (getActiveSemanticSearch(engine.userId) !== engine) stop();
      else if (categoryNames(categories) !== this.categoriesRead.get(engine)) void this.readUserData(engine);
    });
  }

  /** Reads only what is on this device: indexing never downloads history. */
  private async indexUserData(engine: SemanticSearch): Promise<void> {
    const { categories, recurrentTransactions } = this.repositories;
    // Right after the user accepts, these small lists may not be loaded yet
    await Promise.all([categories.waitUntilReady(), recurrentTransactions.waitUntilReady()]);
    if (getActiveSemanticSearch(engine.userId) !== engine) return;

    const paths = categoryPaths(categories.getCache());
    const names = categoryNames(categories);
    this.categoriesRead.set(engine, names);
    this.watchCategories(engine);
    const toDocuments = (entries: (EntrySource & { categoryId?: string })[]) =>
      entries.map((entry) => entryDocument(entry, entry.categoryId ? paths.get(entry.categoryId) : undefined));

    void engine.collection('categories').sync([...paths].map(([id, text]) => ({ id, text })));
    void engine.collection('recurrentTransactions').sync(toDocuments(recurrentTransactions.getCache()));

    await Promise.all(HISTORY_REPOSITORIES.map(async (name) => {
      const collection = engine.collection(name);
      const last = this.historyReads.get(collection);
      const startedAt = new Date(Date.now() - CLOCK_MARGIN_MS);
      try {
        if (last?.categories === names) await indexChanges(this.repositories[name], last.at, collection, toDocuments);
        // Reading everything again happens while the person uses the app: one part at a time, when idle
        else await indexHistory(this.repositories[name], collection, toDocuments, last ? whenIdle : undefined);
        this.historyReads.set(collection, { at: startedAt, categories: names });
      } catch (error) {
        console.warn(`Could not read ${name} to prepare the search`, error);
      }
    }));
  }
}

/** Changes when a category is created, deleted, renamed or moved. */
function categoryNames(categories: Repositories['categories']): string {
  return JSON.stringify([...categoryPaths(categories.getCache())].sort());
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
