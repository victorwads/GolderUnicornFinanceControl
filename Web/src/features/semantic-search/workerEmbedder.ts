import { modelIdOf } from './models';
import type { Embedder, EmbeddingDevice, EmbeddingModelConfig, EmbeddingRole, ModelStatus } from './types';

export type WorkerRequest =
  | { type: 'load'; model: EmbeddingModelConfig; device: EmbeddingDevice }
  | { type: 'embed'; requestId: number; texts: string[] };

export type WorkerResponse =
  | { type: 'progress'; loadedBytes: number; totalBytes: number }
  | { type: 'ready'; loadMs: number }
  | { type: 'embedded'; requestId: number; vectors: Float32Array[] }
  | { type: 'error'; requestId?: number; message: string };

export interface WorkerEmbedderOptions {
  model: EmbeddingModelConfig;
  /** Skips detection. Used by the benchmark to force the fallback. */
  device?: EmbeddingDevice;
  /** After a failure, calls reject at once for this long before loading is tried again. */
  retryAfterMs?: number;
  createWorker?: () => Worker;
  detectDevice?: () => Promise<EmbeddingDevice>;
}

interface PendingCall {
  resolve: (vectors: Float32Array[]) => void;
  reject: (error: Error) => void;
}

const DEFAULT_RETRY_AFTER_MS = 60_000;

async function detectBestDevice(): Promise<EmbeddingDevice> {
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
    return (await gpu?.requestAdapter()) ? 'webgpu' : 'wasm';
  } catch {
    return 'wasm';
  }
}

function createEmbeddingWorker(): Worker {
  return new Worker(new URL('./embedding.worker.ts', import.meta.url), { type: 'module', name: 'embeddings' });
}

/** Runs the model in a Web Worker. Nothing is downloaded until load() or embed() is called. */
export class WorkerEmbedder implements Embedder {
  readonly modelId: string;
  readonly minVectorScore: number;
  status: ModelStatus;
  private readonly listeners = new Set<(status: ModelStatus) => void>();
  private worker: Worker | null = null;
  private ready: Promise<Worker> | null = null;
  private abortLoad: ((error: Error) => void) | null = null;
  private failure: { error: Error; at: number } | null = null;
  private readonly pending = new Map<number, PendingCall>();
  private nextRequestId = 1;
  private disposed = false;

  constructor(private readonly options: WorkerEmbedderOptions) {
    this.modelId = modelIdOf(options.model);
    this.minVectorScore = options.model.minVectorScore;
    this.status = { state: 'idle', totalBytes: options.model.downloadBytes };
  }

  subscribe(listener: (status: ModelStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async load(): Promise<void> {
    await this.workerWhenReady();
  }

  async embed(texts: string[], role: EmbeddingRole): Promise<Float32Array[]> {
    if (!texts.length) return [];
    const worker = await this.workerWhenReady();
    const { queryPrefix = '', documentPrefix = '' } = this.options.model;
    const prefix = role === 'query' ? queryPrefix : documentPrefix;
    return new Promise((resolve, reject) => {
      if (this.disposed || worker !== this.worker) {
        reject(new Error('Embedder is no longer available'));
        return;
      }
      const requestId = this.nextRequestId;
      this.nextRequestId += 1;
      this.pending.set(requestId, { resolve, reject });
      this.send(worker, { type: 'embed', requestId, texts: texts.map((text) => prefix + text) });
    });
  }

  dispose(): void {
    this.disposed = true;
    this.stop(new Error('Embedder was disposed'));
  }

  private workerWhenReady(): Promise<Worker> {
    if (this.disposed) return Promise.reject(new Error('Embedder was disposed'));
    if (this.ready) return this.ready;
    const retryAfterMs = this.options.retryAfterMs ?? DEFAULT_RETRY_AFTER_MS;
    if (this.failure && Date.now() - this.failure.at < retryAfterMs) return Promise.reject(this.failure.error);

    this.setStatus({ state: 'loading', loadedBytes: 0, totalBytes: this.options.model.downloadBytes });
    this.ready = this.start().catch((reason) => {
      const error = reason instanceof Error ? reason : new Error(String(reason));
      this.fail(error);
      throw error;
    });
    return this.ready;
  }

  private async start(): Promise<Worker> {
    const device = this.options.device ?? await (this.options.detectDevice ?? detectBestDevice)();
    if (this.disposed) throw new Error('Embedder was disposed');
    if (device === 'wasm') return this.startOn('wasm');
    try {
      return await this.startOn('webgpu');
    } catch (error) {
      if (this.disposed || this.options.device) throw error;
      // A failed WebGPU start leaves the runtime unusable, so WASM gets a new worker.
      this.worker?.terminate();
      return this.startOn('wasm', error instanceof Error ? error.message : String(error));
    }
  }

  private startOn(device: EmbeddingDevice, webgpuError?: string): Promise<Worker> {
    return new Promise((resolve, reject) => {
      const worker = (this.options.createWorker ?? createEmbeddingWorker)();
      this.worker = worker;
      this.abortLoad = reject;
      let isReady = false;

      const fail = (error: Error) => {
        if (isReady && this.worker === worker) this.fail(error);
        reject(error);
      };
      worker.onerror = (event) => fail(new Error(event.message || 'Embedding worker failed'));
      worker.onmessageerror = () => fail(new Error('Embedding worker sent an unreadable message'));
      worker.onmessage = ({ data }: MessageEvent<WorkerResponse>) => {
        switch (data.type) {
          case 'progress':
            this.setStatus({
              state: 'loading',
              loadedBytes: data.loadedBytes,
              totalBytes: Math.max(data.totalBytes, this.options.model.downloadBytes),
            });
            break;
          case 'ready':
            isReady = true;
            this.failure = null;
            this.setStatus({ state: 'ready', device, loadMs: data.loadMs, webgpuError });
            resolve(worker);
            break;
          case 'embedded':
            this.pending.get(data.requestId)?.resolve(data.vectors);
            this.pending.delete(data.requestId);
            break;
          case 'error':
            if (data.requestId === undefined) {
              fail(new Error(data.message));
              break;
            }
            this.pending.get(data.requestId)?.reject(new Error(data.message));
            this.pending.delete(data.requestId);
            break;
        }
      };
      this.send(worker, { type: 'load', model: this.options.model, device });
    });
  }

  private send(worker: Worker, message: WorkerRequest): void {
    worker.postMessage(message);
  }

  private fail(error: Error): void {
    this.failure = { error, at: Date.now() };
    this.stop(error);
    if (!this.disposed) this.setStatus({ state: 'failed', error });
  }

  private setStatus(status: ModelStatus): void {
    this.status = status;
    this.listeners.forEach((listener) => listener(status));
  }

  private stop(error: Error): void {
    this.worker?.terminate();
    this.worker = null;
    this.ready = null;
    this.abortLoad?.(error);
    this.abortLoad = null;
    for (const call of this.pending.values()) call.reject(error);
    this.pending.clear();
  }
}
