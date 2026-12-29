import { env, pipeline, type FeatureExtractionPipeline, type ProgressInfo } from '@huggingface/transformers';
import wasmLoaderUrl from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';
import wasmBinaryUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import webgpuLoaderUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
import webgpuBinaryUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import type { EmbeddingDevice, EmbeddingModelConfig } from './types';
import type { WorkerRequest, WorkerResponse } from './workerEmbedder';

interface WorkerScope {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerResponse, transfer?: Transferable[]): void;
  fetch: typeof fetch;
}

const scope = self as unknown as WorkerScope;
let extractor: FeatureExtractionPipeline | null = null;
let pooling: EmbeddingModelConfig['pooling'] = 'mean';
let queue: Promise<void> = Promise.resolve();

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.name + ': ' + error.message : String(error);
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

async function embed(texts: string[]): Promise<Float32Array[]> {
  if (!extractor) throw new Error('Embedding model is not loaded');
  const output = await extractor(texts, { pooling, normalize: true });
  const data = output.data as Float32Array;
  const dimensions = output.dims[1];
  const vectors = texts.map((_, index) => data.slice(index * dimensions, (index + 1) * dimensions));
  output.dispose();
  if (vectors.some((vector) => !Number.isFinite(vector[0]))) throw new Error('Model returned invalid vectors');
  return vectors;
}

async function load(model: EmbeddingModelConfig, device: EmbeddingDevice): Promise<void> {
  const start = performance.now();
  // Served by the app itself: the library default would run code from a public CDN next to decrypted text.
  env.backends.onnx.wasm!.wasmPaths = device === 'webgpu'
    ? { mjs: webgpuLoaderUrl, wasm: webgpuBinaryUrl }
    : { mjs: wasmLoaderUrl, wasm: wasmBinaryUrl };
  env.useWasmCache = import.meta.env.PROD;

  pooling = model.pooling;
  extractor = await pipeline('feature-extraction', model.repo, {
    revision: model.revision,
    dtype: model.dtype,
    device,
    progress_callback: createProgressReporter(),
  });
  await embed(['aquecimento']);
  // Everything is in memory now. Texts and vectors have no reason to use the network.
  scope.fetch = () => Promise.reject(new Error('Network access is disabled in the embedding worker'));
  scope.postMessage({ type: 'ready', loadMs: performance.now() - start });
}

async function handle(request: WorkerRequest): Promise<void> {
  if (request.type === 'load') {
    await load(request.model, request.device).catch((error) =>
      scope.postMessage({ type: 'error', message: errorMessage(error) }));
    return;
  }
  try {
    const vectors = await embed(request.texts);
    scope.postMessage(
      { type: 'embedded', requestId: request.requestId, vectors },
      vectors.map((vector) => vector.buffer as ArrayBuffer),
    );
  } catch (error) {
    scope.postMessage({ type: 'error', requestId: request.requestId, message: errorMessage(error) });
  }
}

// The runtime handles one inference at a time.
scope.onmessage = ({ data }) => {
  queue = queue.then(() => handle(data));
};
