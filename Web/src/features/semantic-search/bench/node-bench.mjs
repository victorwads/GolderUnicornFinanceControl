// Compares candidate models with ONNX Runtime WASM, the same runtime the browser fallback uses.
// Run: docker compose exec -T web node src/features/semantic-search/bench/node-bench.mjs [model...]
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import * as ort from 'onnxruntime-web';
import { Tokenizer } from '@huggingface/tokenizers';
import { benchDocuments, benchNegativeQueries, benchQueries, measureRanking } from './dataset.ts';
import { rankHybrid } from '../hybridRanking.ts';

const cacheDir = process.env.BENCH_CACHE ?? '/root/embed-bench';
const models = {
  'e5-small-q8': { repo: 'Xenova/multilingual-e5-small', file: 'onnx/model_quantized.onnx', query: 'query: ', passage: 'passage: ' },
  'minilm-l12-q8': { repo: 'Xenova/paraphrase-multilingual-MiniLM-L12-v2', file: 'onnx/model_quantized.onnx' },
  'granite-97m-r2-q8': { repo: 'onnx-community/granite-embedding-97m-multilingual-r2-ONNX', file: 'onnx/model_quantized.onnx', pooling: 'cls' },
  'bekko-a8m': { repo: 'hotchpotch/bekko-embedding-v1-a8m', file: 'onnx/model.onnx' },
  'bekko-a25m': { repo: 'hotchpotch/bekko-embedding-v1-a25m', file: 'onnx/model.onnx' },
  'embeddinggemma-q4': { repo: 'onnx-community/embeddinggemma-300m-ONNX', file: 'onnx/model_q4.onnx', data: 'onnx/model_q4.onnx_data', output: 'sentence_embedding', query: 'task: search result | query: ', passage: 'title: none | text: ' },
};

async function download(repo, file) {
  const path = cacheDir + '/' + (repo + '/' + file).replaceAll('/', '__');
  try { return await readFile(path); } catch { /* not cached yet */ }
  const response = await fetch('https://huggingface.co/' + repo + '/resolve/main/' + file);
  if (!response.ok) throw new Error(file + ' ' + response.status);
  const bytes = Buffer.from(await response.arrayBuffer());
  await writeFile(path, bytes);
  return bytes;
}

async function load(model) {
  const files = [model.file, 'tokenizer.json', 'tokenizer_config.json', ...(model.data ? [model.data] : [])];
  const [onnx, tokenizerJson, tokenizerConfig, data] = await Promise.all(files.map((file) => download(model.repo, file)));
  const bytes = onnx.length + tokenizerJson.length + tokenizerConfig.length + (data?.length ?? 0);
  const start = performance.now();
  const tokenizer = new Tokenizer(JSON.parse(tokenizerJson), JSON.parse(tokenizerConfig));
  const session = await ort.InferenceSession.create(new Uint8Array(onnx), {
    executionProviders: ['wasm'],
    ...(data ? { externalData: [{ path: model.data.split('/').pop(), data: new Uint8Array(data) }] } : {}),
  });
  const loadMs = performance.now() - start;

  // One text at a time: q8 models use dynamic quantization, so padding in a batch changes the vectors.
  async function embed(text) {
    const { ids } = tokenizer.encode(text);
    const shape = [1, ids.length];
    const tensor = (values) => new ort.Tensor('int64', BigInt64Array.from(values, BigInt), shape);
    const feeds = {};
    for (const name of session.inputNames) {
      if (name === 'input_ids') feeds[name] = tensor(ids);
      else if (name === 'attention_mask') feeds[name] = tensor(ids.map(() => 1));
      else if (name === 'token_type_ids') feeds[name] = tensor(ids.map(() => 0));
      else throw new Error('unexpected input ' + name);
    }
    const outputs = await session.run(feeds);
    const output = outputs[model.output ?? 'last_hidden_state'] ?? outputs[session.outputNames[0]];
    const size = output.dims.at(-1);
    const vector = new Float32Array(size);
    const rows = output.dims.length === 2 || model.pooling === 'cls' ? 1 : ids.length;
    for (let row = 0; row < rows; row += 1) for (let i = 0; i < size; i += 1) vector[i] += output.data[row * size + i];
    const norm = Math.hypot(...vector);
    return vector.map((value) => value / norm);
  }
  return { embed, bytes, loadMs };
}

const percent = (value) => Number((value * 100).toFixed(1));
const metrics = (rankings) => {
  const { recallAt5, mrrAt10, ndcgAt10 } = measureRanking(rankings);
  return [percent(recallAt5), percent(mrrAt10), percent(ndcgAt10)];
};

ort.env.wasm.numThreads = 1; // The app is not cross-origin isolated, so browsers give it one thread.
await mkdir(cacheDir, { recursive: true });
const requested = process.argv.slice(2);
for (const name of requested.length ? requested : Object.keys(models)) {
  const model = models[name];
  const { embed, bytes, loadMs } = await load(model);
  await embed('aquecimento');
  const report = { model: name, downloadMB: Number((bytes / 1e6).toFixed(1)), loadMs: Math.round(loadMs) };
  for (const variant of ['description', 'description+category']) {
    const documents = benchDocuments.map((d) => ({ id: d.id, text: variant === 'description' ? d.description : d.description + ' | ' + d.category }));
    const times = [];
    const timed = async (text) => { const t = performance.now(); const v = await embed(text); times.push(performance.now() - t); return v; };
    const vectors = new Map();
    for (const document of documents) vectors.set(document.id, await timed((model.passage ?? '') + document.text));
    const queries = [];
    for (const item of benchQueries) queries.push({ ...item, vector: await timed((model.query ?? '') + item.query) });
    times.sort((a, b) => a - b);
    const evaluate = (vectorWeight, subset = queries) => metrics(subset.map(({ query, vector, relevant }) => ({
      relevant,
      ids: rankHybrid({ query, documents, vectorWeight, queryVector: vectorWeight === 0 ? null : vector, vectorOf: (id) => vectors.get(id) }).map((hit) => hit.id),
    })));
    // Vector only: text is blanked so that it cannot contribute.
    const vectorOnly = (subset = queries) => metrics(subset.map(({ query, vector, relevant }) => ({
      relevant,
      ids: rankHybrid({ query, documents: documents.map(({ id }) => ({ id, text: '' })), queryVector: vector, vectorOf: (id) => vectors.get(id), vectorWeight: 1 }).map((hit) => hit.id),
    })));
    const best = (vector) => Math.max(...rankHybrid({ query: 'x', documents, queryVector: vector, vectorOf: (id) => vectors.get(id), vectorWeight: 1 }).map((hit) => hit.vectorScore));
    const negatives = [];
    for (const query of benchNegativeQueries) negatives.push(best(await embed((model.query ?? '') + query)));
    const positives = queries.map(({ vector, relevant }) => rankHybrid({ query: 'x', documents, queryVector: vector, vectorOf: (id) => vectors.get(id), vectorWeight: 1, limit: 99 }).filter((h) => relevant.includes(h.id))[0].vectorScore).sort((a, b) => a - b);
    const semantic = queries.filter((query) => query.kind === 'semantic');
    report[variant] = {
      'p50ms/p95ms': [times[Math.floor(times.length / 2)], times[Math.floor(times.length * 0.95)]].map((t) => Number(t.toFixed(1))),
      'columns': 'recall@5, mrr@10, ndcg@10',
      text: evaluate(0),
      vector: vectorOnly(),
      vectorSemanticOnly: vectorOnly(semantic),
      hybrid30: evaluate(0.3),
      hybrid50: evaluate(0.5),
      hybrid60: evaluate(0.6),
      hybrid70: evaluate(0.7),
      hybrid80: evaluate(0.8),
      positiveCosine: ['p10', positives[4], 'p50', positives[20]].map((v) => typeof v === 'number' ? Number(v.toFixed(3)) : v),
      negativeCosineMax: Number(Math.max(...negatives).toFixed(3)),
    };
  }
  console.log(JSON.stringify(report));
}
