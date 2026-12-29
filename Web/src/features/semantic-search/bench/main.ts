/**
 * Runs the real model and the real IndexedDB store in a browser, with synthetic data only.
 * Dev server only: no production entry point imports this file.
 * Open /src/features/semantic-search/bench/index.html (?device=wasm forces the fallback).
 * The page reloads itself once; the final report goes to window.__BENCH_RESULT__.
 */
import { rankHybrid } from '../hybridRanking';
import { DEFAULT_EMBEDDING_MODEL, deleteDownloadedModels, isModelDownloaded } from '../models';
import { clearSemanticSearch, SemanticSearch } from '../semanticSearch';
import type { EmbeddingDevice, StoredVector } from '../types';
import { IndexedDbVectorStore } from '../vectorStore';
import { WorkerEmbedder } from '../workerEmbedder';
import { benchDocuments, benchNegativeQueries, benchQueries, measureRanking } from './dataset';

const STATE_KEY = 'semantic-search-bench';
const USER_ID = 'bench-user';
const SCALE = 5000;
const SECRET = new Uint8Array(32).fill(7).buffer;

type Report = Record<string, unknown>;
const target = window as unknown as { __BENCH_RESULT__?: Report; __BENCH_PROGRESS__?: Report };
const output = document.getElementById('output')!;
const requested = new URLSearchParams(location.search).get('device');
const device = requested === 'wasm' || requested === 'webgpu' ? requested as EmbeddingDevice : undefined;
const documents = benchDocuments.map((item) => ({ id: item.id, text: item.description + ' | ' + item.category }));

function show(report: Report): void {
  target.__BENCH_PROGRESS__ = report;
  output.textContent = JSON.stringify(report, null, 2);
}

function check(condition: boolean, message: string): void {
  if (!condition) throw new Error('Verificação falhou: ' + message);
}

const round = (value: number) => Number(value.toFixed(1));

async function timed<T>(action: () => Promise<T>): Promise<[T, number]> {
  const start = performance.now();
  const value = await action();
  return [value, round(performance.now() - start)];
}

async function cachedModelBytes(): Promise<number> {
  const cache = await caches.open('transformers-cache');
  let bytes = 0;
  for (const request of await cache.keys()) bytes += (await (await cache.match(request))!.blob()).size;
  return bytes;
}

async function readRawRecords(): Promise<{ payload: ArrayBuffer }[]> {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('semantic-search:' + USER_ID);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const request = database.transaction('vectors').objectStore('vectors').getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    database.close();
  }
}

async function measureModel(report: Report): Promise<void> {
  await clearSemanticSearch();
  await deleteDownloadedModels();
  const cold = new WorkerEmbedder({ model: DEFAULT_EMBEDDING_MODEL, device });
  let progressEvents = 0;
  cold.subscribe((status) => { if (status.state === 'loading') progressEvents += 1; });
  const [, coldLoadMs] = await timed(() => cold.load());
  cold.dispose();
  report.coldLoadMs = coldLoadMs;
  report.progressEvents = progressEvents;
  report.modelBytes = await cachedModelBytes();
  report.isModelDownloaded = await isModelDownloaded();
  show(report);

  const embedder = new WorkerEmbedder({ model: DEFAULT_EMBEDDING_MODEL, device });
  report.warmLoadMs = (await timed(() => embedder.load()))[1];
  report.backend = embedder.status;
  show(report);

  const times: number[] = [];
  const vectors = new Map<string, Float32Array>();
  for (const document of documents) {
    const [[vector], ms] = await timed(() => embedder.embed([document.text], 'document'));
    times.push(ms);
    vectors.set(document.id, vector);
  }
  times.sort((a, b) => a - b);
  report.singleTextMs = { p50: times[Math.floor(times.length / 2)], p95: times[Math.floor(times.length * 0.95)] };
  const batches: number[] = [];
  for (let start = 0; start + 16 <= documents.length; start += 16) {
    const texts = documents.slice(start, start + 16).map((document) => document.text);
    batches.push((await timed(() => embedder.embed(texts, 'document')))[1]);
  }
  report.batchOf16Ms = batches;

  const queryVectors: Float32Array[] = [];
  for (const item of benchQueries) queryVectors.push((await embedder.embed([item.query], 'query'))[0]);
  const evaluate = (useVectors: boolean) => measureRanking(benchQueries.map((item, index) => ({
    relevant: item.relevant,
    ids: rankHybrid({
      query: item.query,
      documents,
      queryVector: useVectors ? queryVectors[index] : null,
      vectorOf: (id) => vectors.get(id),
      minVectorScore: DEFAULT_EMBEDDING_MODEL.minVectorScore,
    }).map((hit) => hit.id),
  })));
  report.quality = { text: evaluate(false), hybrid: evaluate(true) };
  const negatives: Record<string, number> = {};
  for (const query of benchNegativeQueries) {
    const [vector] = await embedder.embed([query], 'query');
    negatives[query] = rankHybrid({ query, documents, queryVector: vector, vectorOf: (id) => vectors.get(id), vectorWeight: 1 })[0].vectorScore!;
  }
  report.unrelatedQueriesBestCosine = negatives;
  show(report);

  const engine = new SemanticSearch({ userId: USER_ID, encryptionSecret: SECRET, embedder });
  const collection = engine.collection('bench');
  const before = await collection.sync(documents);
  check(before.embedded === 0 && before.missing === documents.length, 'sync não pode usar o modelo antes de loadModel()');
  check(await engine.loadModel(), 'loadModel');
  report.firstSync = { beforeLoadModel: before, afterLoadModel: await collection.reindex(), size: collection.size };
  const response = await collection.search('conta de luz');
  check(response.mode === 'hybrid' && response.results[0].id === 'power1', 'busca híbrida por "conta de luz"');
  engine.close();
}

async function measurePersistence(report: Report): Promise<void> {
  const embedder = new WorkerEmbedder({ model: DEFAULT_EMBEDDING_MODEL, device });
  const engine = new SemanticSearch({ userId: USER_ID, encryptionSecret: SECRET, embedder });
  const collection = engine.collection('bench');
  const changed = documents.slice(1).map((item, index) => (index === 0 ? { ...item, text: 'Lanchonete nova | Alimentação' } : item));
  const restored = await collection.sync(changed);
  check(restored.reused === documents.length - 2, 'vetores reaproveitados após recarregar');
  check(restored.removed === 1 && restored.missing === 1, 'um removido e um alterado');
  check(await engine.loadModel(), 'loadModel após recarregar');
  const updated = await collection.sync(changed);
  check(updated.missing === 0, 'documento alterado reindexado');
  const [response, searchMs] = await timed(() => collection.search('conta de luz'));
  check(response.mode === 'hybrid' && response.results[0].id === 'power1', 'busca após recarregar');
  report.afterReload = { restored, updated, searchMs };

  const raw = await readRawRecords();
  const [vector] = await embedder.embed([changed[1].text], 'document');
  const plain = new Uint8Array(vector.buffer).slice(0, 16).join();
  const leaked = raw.some((record) => new Uint8Array(record.payload).join().includes(plain));
  const wrongKey = new IndexedDbVectorStore(USER_ID, new Uint8Array(32).fill(8).buffer);
  const readWithWrongKey = (await wrongKey.load('bench', engine.modelId)).length;
  wrongKey.close();
  check(raw.length === changed.length && !leaked && readWithWrongKey === 0, 'vetores cifrados em repouso');
  report.atRest = { records: raw.length, plainVectorFound: leaked, readWithWrongKey };
  show(report);

  const store = new IndexedDbVectorStore('bench-scale', SECRET);
  const many: StoredVector[] = Array.from({ length: SCALE }, (_, index) => ({
    namespace: 'scale', id: String(index), hash: String(index), vector: vector.map((value) => value + index * 1e-6),
  }));
  const [, saveMs] = await timed(() => store.save('scale', many));
  const [loaded, loadMs] = await timed(() => store.load('scale', 'scale'));
  const byId = new Map(loaded.map((item) => [item.id, item.vector]));
  const scaleDocuments = many.map(({ id }) => ({ id, text: changed[Number(id) % changed.length].text }));
  const [, rankMs] = await timed(async () => rankHybrid({
    query: 'conta de luz', documents: scaleDocuments, queryVector: vector, vectorOf: (id) => byId.get(id),
  }));
  report.scale = { vectors: loaded.length, saveMs, loadAndDecryptMs: loadMs, rankMs };

  const cleared = await clearSemanticSearch();
  store.close();
  const left = (await indexedDB.databases()).filter(({ name }) => name?.startsWith('semantic-search:'));
  check(cleared && left.length === 0, 'limpeza de logout');
  const late = await collection.sync(documents);
  const recreated = (await indexedDB.databases()).filter(({ name }) => name?.startsWith('semantic-search:'));
  check(late.status === 'degraded' && recreated.length === 0, 'nada é gravado depois do logout');
  report.logout = { cleared, databasesLeft: left.length };
}

async function run(): Promise<void> {
  const saved = sessionStorage.getItem(STATE_KEY);
  const report: Report = saved ? JSON.parse(saved) : {
    ok: false,
    model: DEFAULT_EMBEDDING_MODEL,
    requestedDevice: device ?? 'auto',
    userAgent: navigator.userAgent,
    crossOriginIsolated,
  };
  sessionStorage.removeItem(STATE_KEY);
  try {
    if (!saved) {
      report.step = 'model';
      show(report);
      await measureModel(report);
      sessionStorage.setItem(STATE_KEY, JSON.stringify(report));
      location.reload();
      return;
    }
    report.step = 'persistence';
    show(report);
    await measurePersistence(report);
    report.ok = true;
    report.step = 'done';
  } catch (error) {
    report.error = error instanceof Error ? { name: error.name, message: error.message, stack: error.stack } : String(error);
    await clearSemanticSearch();
  }
  show(report);
  target.__BENCH_RESULT__ = report;
}

void run();
