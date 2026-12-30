import {
  AutoModel,
  AutoTokenizer,
  env,
  type PreTrainedModel,
  type PreTrainedTokenizer,
  type ProgressInfo,
  type Tensor,
} from '@huggingface/transformers';
import runtimeLoaderUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
import runtimeBinaryUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import { EMBEDDING_MODEL } from '../models/embeddingModel';
import type { WorkerRequest, WorkerResponse } from './workerEmbedder';

interface WorkerScope {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerResponse, transfer?: Transferable[]): void;
  fetch: typeof fetch;
}

const scope = self as unknown as WorkerScope;
let loaded: { tokenizer: PreTrainedTokenizer; network: PreTrainedModel } | null = null;
let queue: Promise<void> = Promise.resolve();

function reportError(error: unknown, reason: 'gpu-lost' | 'error'): void {
  const message = error instanceof Error ? error.name + ': ' + error.message : String(error);
  scope.postMessage({ type: 'error', message, reason });
}

function createProgressReporter() {
  const files = new Map<string, { loaded: number; total: number }>();
  let lastReport = 0;
  return (info: ProgressInfo) => {
    if (info.status !== 'progress') return;
    files.set(info.file, { loaded: info.loaded, total: info.total });
    if (Date.now() - lastReport < 100) return;
    lastReport = Date.now();
    let loadedBytes = 0;
    let totalBytes = 0;
    for (const file of files.values()) {
      loadedBytes += file.loaded;
      totalBytes += file.total;
    }
    scope.postMessage({ type: 'progress', loadedBytes, totalBytes });
  };
}

function truncateAndNormalize(vector: Float32Array): Float32Array {
  const kept = vector.slice(0, EMBEDDING_MODEL.dimensions);
  const norm = Math.hypot(...kept);
  if (!norm || !Number.isFinite(norm)) throw new Error('Model returned an invalid vector');
  return kept.map((value) => value / norm);
}

async function embed(texts: string[]): Promise<Float32Array[]> {
  if (!loaded) throw new Error('Embedding model is not loaded');
  const inputs = loaded.tokenizer(texts, { padding: true, truncation: true, max_length: EMBEDDING_MODEL.maxTokens });
  const outputs = await loaded.network(inputs) as Record<string, Tensor>;
  try {
    const [, size] = outputs.sentence_embedding.dims;
    const values = outputs.sentence_embedding.data as Float32Array;
    return texts.map((_, row) => truncateAndNormalize(values.slice(row * size, (row + 1) * size)));
  } finally {
    Object.values(outputs).forEach((tensor) => tensor.dispose());
  }
}

/** The runtime also has a processor version. It must never take over silently. */
async function watchGpu(): Promise<void> {
  const device = await env.backends.onnx.webgpu?.device as unknown as { lost: Promise<{ message: string }> } | undefined;
  if (!device) throw new Error('The model did not start on WebGPU');
  void device.lost.then(({ message }) => reportError(new Error('WebGPU device lost: ' + message), 'gpu-lost'));
}

async function load(): Promise<void> {
  const start = performance.now();
  // Served by the app itself: the library default would run code from a public CDN next to decrypted text.
  env.backends.onnx.wasm!.wasmPaths = { mjs: runtimeLoaderUrl, wasm: runtimeBinaryUrl };
  // The service worker keeps the runtime and drops old versions; a copy of the library would stay forever
  env.useWasmCache = false;
  // The library asks for the size of this file before loading and never reads it
  const download = env.fetch;
  env.fetch = (input, init) => String(input).endsWith('/generation_config.json')
    ? Promise.resolve(new Response(null, { status: 404 }))
    : download(input, init);

  const { repo, revision, dtype } = EMBEDDING_MODEL;
  const options = { revision, progress_callback: createProgressReporter() };
  const [tokenizer, network] = await Promise.all([
    AutoTokenizer.from_pretrained(repo, options),
    AutoModel.from_pretrained(repo, { ...options, dtype, device: 'webgpu' }),
  ]);
  loaded = { tokenizer, network };
  await watchGpu();
  await embed(['aquecimento']);
  // Everything is in memory now. Texts and vectors have no reason to use the network.
  const refuse = () => Promise.reject(new Error('Network access is disabled in the embedding worker'));
  scope.fetch = refuse;
  env.fetch = refuse;
  scope.postMessage({ type: 'ready', loadMs: performance.now() - start });
}

async function handle(request: WorkerRequest): Promise<void> {
  try {
    if (request.type === 'load') {
      await load();
      return;
    }
    const vectors = await embed(request.texts);
    scope.postMessage(
      { type: 'embedded', requestId: request.requestId, vectors },
      vectors.map((vector) => vector.buffer as ArrayBuffer),
    );
  } catch (error) {
    // After a good start, an inference only fails when the graphics device does, for example without memory
    reportError(error, request.type === 'load' ? 'error' : 'gpu-lost');
  }
}

// The runtime handles one inference at a time.
scope.onmessage = ({ data }) => {
  queue = queue.then(() => handle(data));
};
