import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const app = vi.hoisted(() => ({ uid: 'user' as string | null, secret: true, repositories: {} as Record<string, unknown> }));
const embedders = vi.hoisted(() => [] as { status: unknown; embedded: string[] }[]);
const gpu = vi.hoisted(() => ({ isCompatible: true }));
const model = vi.hoisted(() => ({ isDownloaded: true, opening: Promise.resolve() }));
const removeModel = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@configs', () => ({ getCurrentUser: () => (app.uid ? { uid: app.uid } : null) }));
vi.mock('../../features/semantic-search/services/modelCache', () => ({ deleteDownloadedModel: removeModel, isModelDownloaded: async () => model.isDownloaded }));
vi.mock('../../features/semantic-search/services/webGpu', () => ({ canRunModel: async () => gpu.isCompatible }));
vi.mock('../../features/semantic-search/services/workerEmbedder', () => ({
  WorkerEmbedder: class {
    modelId = 'model';
    status: unknown = { state: 'idle' };
    embedded: string[] = [];
    constructor() { embedders.push(this); }
    subscribe() { return () => undefined; }
    async load() {
      await model.opening;
      this.status = { state: 'ready', loadMs: 1 };
    }
    async embed(texts: string[]) {
      this.embedded.push(...texts);
      return texts.map(() => new Float32Array([1]));
    }
    dispose() {}
  },
}));

import { ProjectStorage } from '@utils/ProjectStorage';
import { clearSemanticSearch } from '../../features/semantic-search/services/semanticSearch';
import { semanticSearchPreferences } from '../../features/semantic-search/services/semanticSearchPreferences';
import { SemanticSearchService } from './SemanticSearchService';

let service: SemanticSearchService;
const createService = (userId: string) => new SemanticSearchService(userId, app.repositories as never, () => app.secret);
const acceptSemanticSearch = () => service.accept();
const startSemanticSearch = () => service.start();
const getSemanticSearch = () => service.getSearch();
const getSemanticSearchState = () => service.getState();
const openForSearch = (domain: string) => service.openForSearch(domain);
const removeSemanticSearch = () => service.remove();
const setIndexingPaused = (paused: boolean) => service.setPaused(paused);
const vectors = () => ({
  load: async () => [], save: async () => {}, remove: async () => {}, pruneOtherModels: async () => {},
  close: () => {}, destroy: async () => {},
});

const repository = (items: object[], loading: Promise<void> = Promise.resolve()) => {
  const listeners: (() => void)[] = [];
  return {
    waitUntilReady: () => loading,
    getCache: () => items,
    addUpdatedEventListenner: (listener: () => void) => {
      listeners.push(listener);
      return () => undefined;
    },
    change(index: number, item: object) {
      items[index] = item;
      listeners.forEach((listener) => listener());
    },
  };
};
const history = (stored: object[], changes: { items?: object[]; deletedIds?: string[] } = {}, complete = true) => ({
  getChangesSince: vi.fn(async (_since: Date) => ({ items: [], deletedIds: [], ...changes })),
  walkLocal: vi.fn(async (_options: object, visit: (items: object[]) => unknown) => {
    for (const item of stored) await visit([item]);
    return { complete, confirmed: false, missing: [] };
  }),
});

beforeEach(async () => {
  await clearSemanticSearch();
  ProjectStorage.clear();
  embedders.length = 0;
  gpu.isCompatible = true;
  model.isDownloaded = true;
  model.opening = Promise.resolve();
  app.uid = 'user';
  app.secret = true;
  app.repositories = {
    categories: repository([{ id: 'home', name: 'Moradia' }]),
    accountTransactions: history([{ id: 'enel', description: 'ENEL 1234', categoryId: 'home', value: -98.7 }]),
    creditCardsTransactions: history([]),
    recurrentTransactions: repository([{ id: 'rent', description: 'Aluguel' }]),
    semanticVectors: vectors(),
  };
  service = createService('user');
});

describe('SemanticSearchService', () => {
  it('stays off until the user accepts', async () => {
    expect(getSemanticSearch()).toBeNull();
    expect(await startSemanticSearch()).toBe(false);
    expect(embedders).toHaveLength(0);
  });

  it('stays off while the user data is locked', async () => {
    app.secret = false;
    expect(await acceptSemanticSearch()).toBe(false);
    expect(embedders).toHaveLength(0);
  });

  it('waits for the lists still loading before saying that the records are ready', async () => {
    let finish = () => undefined as void;
    const loading = new Promise<void>((resolve) => { finish = resolve; });
    app.repositories.categories = repository([{ id: 'home', name: 'Moradia' }], loading);
    await acceptSemanticSearch();
    expect(getSemanticSearchState()).toMatchObject({ total: 0, isReading: true });
    finish();
    await vi.waitFor(() => expect(getSemanticSearchState()).toMatchObject({ indexed: 3, total: 3, isReading: false }));
  });

  it('indexes what is on the device, without amounts', async () => {
    expect(await acceptSemanticSearch()).toBe(true);
    await vi.waitFor(() => expect(getSemanticSearchState()).toMatchObject({ indexed: 3, total: 3 }));
    expect(embedders[0].embedded.sort()).toEqual([
      'Aluguel | aluguel, financiamento imobiliario, rent', 'ENEL | Moradia | luz, energia, energia eletrica, eletricidade', 'Moradia',
    ]);
  });

  it('walks the history once and then follows only the changes', async () => {
    const entries = history(
      [{ id: 'old', description: 'ENEL' }, { id: 'gone', description: 'Cinema' }],
      { items: [{ id: 'new', description: 'Uber' }], deletedIds: ['gone'] },
    );
    app.repositories.accountTransactions = entries;
    await acceptSemanticSearch();
    await vi.waitFor(() => expect(getSemanticSearchState()).toMatchObject({ indexed: 4, total: 4, isPartial: false }));
    const before = Date.now();
    await startSemanticSearch();
    await vi.waitFor(() => expect(embedders[0].embedded.some((text) => text.startsWith('Uber'))).toBe(true));
    await vi.waitFor(() => expect(getSemanticSearchState()).toMatchObject({ indexed: 4, total: 4, isPartial: false }));
    expect(entries.walkLocal).toHaveBeenCalledOnce();
    expect(entries.getChangesSince.mock.calls[0][0].getTime()).toBeLessThan(before);
  });

  it('says that the search is partial when the device lacks part of the history', async () => {
    app.repositories.accountTransactions = history([{ id: 'recent', description: 'ENEL' }], {}, false);
    await acceptSemanticSearch();
    await vi.waitFor(() => expect(getSemanticSearchState()).toMatchObject({ indexed: 3, isPartial: true }));
  });

  it('keeps one engine per user and never reuses the one of another account', async () => {
    await acceptSemanticSearch();
    const first = getSemanticSearch();
    expect(getSemanticSearch()).toBe(first);
    app.uid = 'other';
    expect(getSemanticSearch()).toBeNull();
    const other = createService('other').getSearch();
    expect(other).not.toBe(first);
    expect(other?.userId).toBe('other');
  });

  it('starts and remembers nothing on an incompatible device', async () => {
    gpu.isCompatible = false;
    expect(await acceptSemanticSearch()).toBe(false);
    gpu.isCompatible = true;
    expect(getSemanticSearch()).toBeNull();
    expect(embedders).toHaveLength(0);
  });

  it('does not try a failed model again until the user asks', async () => {
    await acceptSemanticSearch();
    embedders[0].status = { state: 'failed', error: new Error('x'), reason: 'gpu-lost' };
    expect(await startSemanticSearch()).toBe(false);
    expect(embedders).toHaveLength(1);
    expect(await acceptSemanticSearch()).toBe(true);
    expect(embedders).toHaveLength(2);
  });

  it('reads the old entries again when a category is renamed, without a new search', async () => {
    const categories = repository([{ id: 'home', name: 'Moradia' }]);
    app.repositories.categories = categories;
    const entries = history([{ id: 'old', description: 'ENEL', categoryId: 'home' }]);
    app.repositories.accountTransactions = entries;
    await acceptSemanticSearch();
    await vi.waitFor(() => expect(getSemanticSearchState()).toMatchObject({ indexed: 3, total: 3 }));

    categories.change(0, { id: 'home', name: 'Casa' });
    await vi.waitFor(() => expect(embedders[0].embedded.some((text) => text.startsWith('ENEL | Casa'))).toBe(true));
    expect(entries.walkLocal).toHaveBeenCalledTimes(2);

    // A change that keeps the names costs nothing
    categories.change(0, { id: 'home', name: 'Casa' });
    await startSemanticSearch();
    await vi.waitFor(() => expect(entries.getChangesSince).toHaveBeenCalledOnce());
    expect(entries.walkLocal).toHaveBeenCalledTimes(2);
  });

  describe('first search', () => {
    let open = () => undefined as void;
    beforeEach(() => {
      model.opening = new Promise<void>((resolve) => { open = resolve; });
      // Accepted before this session: nothing is loaded yet
      semanticSearchPreferences.setAccepted(true);
    });
    afterEach(() => { vi.useRealTimers(); });
    const track = (promise: Promise<void>) => {
      const state = { isDone: false };
      void promise.then(() => { state.isDone = true; });
      return state;
    };

    it('waits for the model and the index', async () => {
      const first = track(openForSearch('categories'));
      const second = track(openForSearch('categories'));
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect([first.isDone, second.isDone]).toEqual([false, false]);
      open();
      await vi.waitFor(() => expect([first.isDone, second.isDone]).toEqual([true, true]));
      expect(embedders[0].embedded).toContain('Moradia');
    });

    it('gives up after five seconds, and only the first one waits', async () => {
      vi.useFakeTimers();
      const first = track(openForSearch('categories'));
      await vi.advanceTimersByTimeAsync(4999);
      expect(first.isDone).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(first.isDone).toBe(true);
      const later = track(openForSearch('categories'));
      await vi.advanceTimersByTimeAsync(0);
      expect(later.isDone).toBe(true);
    });

    it('does not wait for domains without meaning, or for a download', async () => {
      await openForSearch('banks');
      model.isDownloaded = false;
      await openForSearch('categories');
      expect(embedders).toHaveLength(1);
    });

    it('does not try to open offline a model that is not on the device', async () => {
      model.isDownloaded = false;
      const offline = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      await openForSearch('categories');
      expect(embedders[0].status).toEqual({ state: 'idle' });
      offline.mockRestore();
    });

    it('does nothing while the feature is off', async () => {
      semanticSearchPreferences.setAccepted(false);
      await openForSearch('categories');
      expect(embedders).toHaveLength(0);
    });
  });

  it('remembers the pause and forgets everything on removal', async () => {
    await acceptSemanticSearch();
    setIndexingPaused(true);
    await clearSemanticSearch();
    expect(getSemanticSearch()?.state.paused).toBe(true);
    await removeSemanticSearch();
    expect(removeModel).toHaveBeenCalled();
    expect(getSemanticSearchState()).toBeNull();
    expect(getSemanticSearch()).toBeNull();
  });
});
