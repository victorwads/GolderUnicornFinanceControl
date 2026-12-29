import { beforeEach, describe, expect, it, vi } from 'vitest';

const app = vi.hoisted(() => ({ uid: 'user' as string | null, secret: true, repositories: {} as Record<string, unknown> }));
const embedders = vi.hoisted(() => [] as { status: unknown; embedded: string[] }[]);
const gpu = vi.hoisted(() => ({ isCompatible: true }));
const removeModel = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@configs', () => ({ getCurrentUser: () => (app.uid ? { uid: app.uid } : null) }));
vi.mock('@repositories', () => ({
  default: () => app.repositories,
  getCurrentRepositoryUserId: () => app.uid,
  CryptoPassRepository: { getSyncHash: () => (app.secret ? { hex: '00', buffer: new Uint8Array(32).buffer } : null) },
}));
vi.mock('./modelCache', () => ({ deleteDownloadedModel: removeModel }));
vi.mock('./webGpu', () => ({ canRunModel: async () => gpu.isCompatible }));
vi.mock('./workerEmbedder', () => ({
  WorkerEmbedder: class {
    modelId = 'model';
    status: unknown = { state: 'idle' };
    embedded: string[] = [];
    constructor() { embedders.push(this); }
    subscribe() { return () => undefined; }
    async load() { this.status = { state: 'ready', loadMs: 1 }; }
    async embed(texts: string[]) {
      this.embedded.push(...texts);
      return texts.map(() => new Float32Array([1]));
    }
    dispose() {}
  },
}));

import { ProjectStorage } from '@utils/ProjectStorage';
import { clearSemanticSearch } from './semanticSearch';
import {
  acceptSemanticSearch, getSemanticSearch, getSemanticSearchState, removeSemanticSearch, setIndexingPaused, startSemanticSearch,
} from './semanticSearchSession';

const repository = (items: object[], loading: Promise<void> = Promise.resolve()) => ({
  waitUntilReady: () => loading,
  getCache: () => items,
});
const history = (stored: object[], changes: { items?: object[]; deletedIds?: string[] } = {}, complete = true) => ({
  getChangesSince: vi.fn(async (_since: Date) => ({ items: [], deletedIds: [], ...changes })),
  walkLocal: vi.fn(async (_options: object, visit: (items: object[]) => void) => {
    stored.forEach((item) => visit([item]));
    return { complete, confirmed: false, missing: [] };
  }),
});

beforeEach(async () => {
  await clearSemanticSearch();
  ProjectStorage.clear();
  embedders.length = 0;
  gpu.isCompatible = true;
  app.uid = 'user';
  app.secret = true;
  app.repositories = {
    categories: repository([{ id: 'home', name: 'Moradia' }]),
    accountTransactions: history([{ id: 'enel', description: 'ENEL 1234', categoryId: 'home', value: -98.7 }]),
    creditCardsTransactions: history([]),
    recurrentTransactions: repository([{ id: 'rent', description: 'Aluguel' }]),
  };
});

describe('semantic search session', () => {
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
    expect(getSemanticSearch()).not.toBe(first);
    expect(getSemanticSearch()?.userId).toBe('other');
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
