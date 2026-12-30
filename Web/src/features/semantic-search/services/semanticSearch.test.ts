import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearSemanticSearch, contentHash, getActiveSemanticSearch, SemanticSearch } from './semanticSearch';
import type { Embedder, EmbeddingRole, ModelStatus, StoredVector, VectorStore } from '../models/types';

/** Meaning by keyword: enough to tell text ranking from vector ranking. */
class FakeEmbedder implements Embedder {
  status: ModelStatus = { state: 'idle' };
  embedded: string[] = [];
  error: Error | null = null;
  disposed = false;
  beforeReturn: () => void | Promise<void> = () => undefined;
  private listeners = new Set<(status: ModelStatus) => void>();

  constructor(readonly modelId = 'fake-v1') {}

  subscribe(listener: (status: ModelStatus) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async load() {
    if (this.error) throw this.error;
    this.status = { state: 'ready', loadMs: 0 };
    this.listeners.forEach((listener) => listener(this.status));
  }

  async embed(texts: string[], role: EmbeddingRole) {
    if (this.error) throw this.error;
    if (role === 'document') this.embedded.push(...texts);
    await this.beforeReturn();
    return texts.map((text) => new Float32Array(/enel|luz/i.test(text) ? [1, 0] : [0, 1]));
  }

  dispose() {
    this.disposed = true;
  }
}

/** In memory, keeping the data after close() as the disk does. */
class PersistentStore implements VectorStore {
  destroyed = false;
  private readonly records = new Map<string, StoredVector & { modelId: string }>();

  async load(namespace: string, modelId: string) {
    return [...this.records.values()].filter((item) => item.namespace === namespace && item.modelId === modelId);
  }

  async save(modelId: string, vectors: StoredVector[]) {
    for (const item of vectors) this.records.set(item.namespace + '/' + item.id, { ...item, modelId });
  }

  async remove(namespace: string, ids: string[]) {
    for (const id of ids) this.records.delete(namespace + '/' + id);
  }

  async pruneOtherModels(modelId: string) {
    for (const [key, item] of this.records) if (item.modelId !== modelId) this.records.delete(key);
  }

  close() {}

  async destroy() {
    this.destroyed = true;
    this.records.clear();
  }
}

const power = { id: 'power', text: 'ENEL Distribuição' };
const market = { id: 'market', text: 'Supermercado' };

function createEngine(embedder = new FakeEmbedder(), store = new PersistentStore(), userId = 'user') {
  return { embedder, store, engine: new SemanticSearch({ userId, embedder, store }) };
}

afterEach(async () => { await clearSemanticSearch(); });

describe('SemanticSearch', () => {
  it('never touches the model before loadModel()', async () => {
    const { engine, embedder } = createEngine();
    const collection = engine.collection('t');
    expect(await collection.sync([power, market])).toMatchObject({ status: 'degraded', embedded: 0, missing: 2 });
    expect(await collection.prepareQuery('supermercado')).toBeNull();
    await expect(engine.embed(['x'], 'query')).rejects.toThrow();
    expect(embedder.embedded).toEqual([]);
    expect(embedder.status.state).toBe('idle');
  });

  it('indexes waiting documents once the model is ready and finds by meaning', async () => {
    const { engine, embedder } = createEngine();
    const collection = engine.collection('t');
    await collection.sync([power, market]);
    expect(await engine.loadModel()).toBe(true);
    await collection.reindex();
    expect(embedder.embedded).toHaveLength(2);
    const relevanceOf = (await collection.prepareQuery('conta de luz'))!;
    expect(['power', 'market', 'unknown'].map(relevanceOf)).toEqual([1, 0, undefined]);
  });

  it('embeds only new and changed documents and deletes missing ones', async () => {
    const { engine, embedder, store } = createEngine();
    await engine.loadModel();
    const collection = engine.collection('t');
    await collection.sync([power, market]);
    embedder.embedded = [];
    const report = await collection.sync([{ ...power, text: 'ENEL fatura' }, { id: 'new', text: 'Padaria' }]);
    expect(report).toMatchObject({ status: 'complete', embedded: 2, removed: 1, total: 2 });
    expect(embedder.embedded).toEqual(['ENEL fatura', 'Padaria']);
    expect((await store.load('t', 'fake-v1')).map((item) => item.id).sort()).toEqual(['new', 'power']);
    await collection.remove(['power']);
    expect(await store.load('t', 'fake-v1')).toHaveLength(1);
  });

  it('reuses stored vectors in the next session, without the model', async () => {
    const store = new PersistentStore();
    const first = createEngine(new FakeEmbedder(), store);
    await first.engine.loadModel();
    await first.engine.collection('t').sync([power, market]);
    first.engine.close();

    const second = createEngine(new FakeEmbedder(), store);
    const report = await second.engine.collection('t').sync([power]);
    expect(report).toMatchObject({ status: 'complete', embedded: 0, reused: 1, removed: 1 });
    expect(second.embedder.embedded).toEqual([]);
    expect(await store.load('t', 'fake-v1')).toHaveLength(1);
  });

  it('does not reuse vectors of another model', async () => {
    const store = new PersistentStore();
    const first = createEngine(new FakeEmbedder('fake-v1'), store);
    await first.engine.loadModel();
    await first.engine.collection('t').sync([power]);
    first.engine.close();

    const second = createEngine(new FakeEmbedder('fake-v2'), store);
    await second.engine.loadModel();
    expect(await second.engine.collection('t').sync([power])).toMatchObject({ embedded: 1, reused: 0 });
    expect(await store.load('t', 'fake-v1')).toEqual([]);
  });

  it('keeps collections apart', async () => {
    const { engine, store } = createEngine();
    await engine.loadModel();
    await engine.collection('a').sync([power]);
    await engine.collection('b').sync([market]);
    await engine.collection('b').sync([]);
    expect(await store.load('a', 'fake-v1')).toHaveLength(1);
    expect(await store.load('b', 'fake-v1')).toHaveLength(0);
  });

  it('falls back to text when the model fails, and recovers', async () => {
    const { engine, embedder } = createEngine();
    embedder.error = new Error('offline');
    expect(await engine.loadModel()).toBe(false);
    const collection = engine.collection('t');
    expect(await collection.sync([power, market])).toMatchObject({ status: 'degraded', missing: 2, error: embedder.error });
    expect(await collection.prepareQuery('enel')).toBeNull();

    embedder.error = null;
    await engine.loadModel();
    expect(await collection.reindex()).toMatchObject({ status: 'complete' });
    embedder.error = new Error('worker crashed');
    expect(await collection.prepareQuery('enel')).toBeNull();
  });

  it('answers with text when the query vector takes too long', async () => {
    const { engine, embedder } = createEngine();
    await engine.loadModel();
    const collection = engine.collection('t');
    await collection.sync([power]);
    embedder.beforeReturn = () => new Promise(() => undefined);
    expect(await collection.prepareQuery('enel', 5)).toBeNull();
  });

  it('embeds equal texts once', async () => {
    const { engine, embedder, store } = createEngine();
    await engine.loadModel();
    const collection = engine.collection('t');
    const twins = ['a', 'b', 'c'].map((id) => ({ id, text: 'Uber' }));
    expect(await collection.sync(twins)).toMatchObject({ status: 'complete', embedded: 3 });
    await collection.upsert([{ id: 'd', text: 'Uber' }]);
    expect(embedder.embedded).toEqual(['Uber']);
    expect(await store.load('t', 'fake-v1')).toHaveLength(4);
  });

  it('pauses between batches, reports the progress and resumes', async () => {
    const { engine, embedder } = createEngine();
    await engine.loadModel();
    const collection = engine.collection('t');
    const others = ['a', 'b', 'c', 'd'].map((id) => ({ id, text: 'Loja ' + id }));
    embedder.beforeReturn = () => engine.pause();
    expect(await collection.sync([power, ...others])).toMatchObject({ status: 'degraded', embedded: 4, missing: 1 });
    expect(engine.state).toMatchObject({ paused: true, indexed: 4, total: 5 });
    expect((await collection.prepareQuery('luz'))!('power')).toBe(1);

    embedder.beforeReturn = () => undefined;
    engine.resume();
    await collection.reindex();
    expect(engine.state).toMatchObject({ paused: false, indexed: 5, total: 5 });
    expect(engine.state).toBe(engine.state);
  });

  it('deletes unknown vectors only after a whole list, and reuses them until then', async () => {
    const store = new PersistentStore();
    const first = createEngine(new FakeEmbedder(), store);
    await first.engine.loadModel();
    await first.engine.collection('t').sync([power, market]);
    first.engine.close();

    const { engine, embedder } = createEngine(new FakeEmbedder(), store);
    const collection = engine.collection('t');
    expect(await collection.upsert([power])).toMatchObject({ reused: 1, removed: 0 });
    expect(engine.state.isPartial).toBe(true);
    expect(await collection.upsert([market])).toMatchObject({ status: 'complete', missing: 0 });
    expect(embedder.embedded).toEqual([]);

    expect(await collection.sync([power])).toMatchObject({ removed: 1 });
    expect(engine.state.isPartial).toBe(false);
    expect(await store.load('t', 'fake-v1')).toHaveLength(1);
  });

  it('works in memory when storage fails', async () => {
    const { engine, store } = createEngine();
    store.load = store.save = store.remove = async () => { throw new Error('quota'); };
    await engine.loadModel();
    const collection = engine.collection('t');
    const report = await collection.sync([power]);
    expect(report).toMatchObject({ status: 'complete', embedded: 1 });
    expect(report.error?.message).toBe('quota');
    expect((await collection.prepareQuery('luz'))!('power')).toBe(1);
  });

  it('discards a vector whose document changed or was deleted while it was computed', async () => {
    const { engine, embedder, store } = createEngine();
    await engine.loadModel();
    const collection = engine.collection('t');
    let later: Promise<unknown> = Promise.resolve();
    embedder.beforeReturn = () => {
      embedder.beforeReturn = () => undefined;
      later = collection.sync([{ ...power, text: 'ENEL nova' }]);
    };
    await collection.sync([power, market]);
    await later;
    const stored = await store.load('t', 'fake-v1');
    expect(stored).toMatchObject([{ id: 'power', hash: contentHash('ENEL nova') }]);
  });

  it('cleans everything on logout and writes nothing afterwards', async () => {
    const { engine, embedder, store } = createEngine();
    await engine.loadModel();
    const collection = engine.collection('t');
    await collection.sync([power]);
    let finish = () => undefined as void;
    embedder.beforeReturn = () => new Promise<void>((resolve) => { finish = resolve; });
    const running = collection.upsert([market]);
    await vi.waitFor(() => expect(embedder.embedded).toContain(market.text));
    expect(getActiveSemanticSearch('user')).toBe(engine);
    expect(getActiveSemanticSearch('other')).toBeNull();

    expect(await clearSemanticSearch()).toBe(true);
    finish();
    await running;
    expect(store.destroyed && embedder.disposed).toBe(true);
    expect(collection.size).toBe(0);
    expect(await store.load('t', 'fake-v1')).toEqual([]);
    expect((await collection.sync([power])).status).toBe('degraded');
    expect(collection.size).toBe(0);
    expect(await engine.loadModel()).toBe(false);
    expect(getActiveSemanticSearch('user')).toBeNull();
  });
});
