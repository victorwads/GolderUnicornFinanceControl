import { EMBEDDING_MODEL, EMBEDDING_MODEL_ID } from '../models/embeddingModel';
import type { Embedder, EmbeddingRole, ModelStatus } from '../models/types';

export type WorkerRequest =
  | { type: 'load' }
  | { type: 'embed'; requestId: number; texts: string[] };

export type WorkerResponse =
  | { type: 'progress'; loadedBytes: number; totalBytes: number }
  | { type: 'ready'; loadMs: number }
  | { type: 'embedded'; requestId: number; vectors: Float32Array[] }
  | { type: 'error'; message: string; reason: 'gpu-lost' | 'error' };

interface PendingCall {
  resolve: (vectors: Float32Array[]) => void;
  reject: (error: Error) => void;
}

function createEmbeddingWorker(): Worker {
  return new Worker(new URL('./embedding.worker.ts', import.meta.url), { type: 'module', name: 'embeddings' });
}

/**
 * Runs the model in a Web Worker. Nothing is downloaded until load() or embed() is called.
 * Any failure is final: a graphics device that failed once would only fail again.
 */
export class WorkerEmbedder implements Embedder {
  readonly modelId = EMBEDDING_MODEL_ID;
  status: ModelStatus = { state: 'idle' };
  private readonly listeners = new Set<(status: ModelStatus) => void>();
  private readonly pending = new Map<number, PendingCall>();
  private worker: Worker | null = null;
  private ready: Promise<Worker> | null = null;
  private stopError: Error | null = null;
  private nextRequestId = 1;

  constructor(private readonly createWorker: () => Worker = createEmbeddingWorker) {}

  subscribe(listener: (status: ModelStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async load(): Promise<void> {
    await this.start();
  }

  async embed(texts: string[], role: EmbeddingRole): Promise<Float32Array[]> {
    if (!texts.length) return [];
    const worker = await this.start();
    const prefix = role === 'query' ? EMBEDDING_MODEL.queryPrefix : EMBEDDING_MODEL.documentPrefix;
    return new Promise((resolve, reject) => {
      if (this.stopError) {
        reject(this.stopError);
        return;
      }
      const requestId = this.nextRequestId;
      this.nextRequestId += 1;
      this.pending.set(requestId, { resolve, reject });
      this.send(worker, { type: 'embed', requestId, texts: texts.map((text) => prefix + text) });
    });
  }

  dispose(): void {
    this.stop(new Error('Embedder was disposed'));
  }

  private start(): Promise<Worker> {
    if (this.stopError) return Promise.reject(this.stopError);
    this.ready ??= new Promise((resolve, reject) => {
      this.setStatus({ state: 'loading', loadedBytes: 0, totalBytes: EMBEDDING_MODEL.downloadBytes });
      const fail = (message: string, reason: 'gpu-lost' | 'error' = 'error') => {
        if (this.stopError) return;
        const error = new Error(message);
        this.stop(error);
        this.setStatus({ state: 'failed', error, reason });
        reject(error);
      };
      const worker = this.createWorker();
      this.worker = worker;
      worker.onerror = (event) => fail(event.message || 'Embedding worker failed');
      worker.onmessageerror = () => fail('Embedding worker sent an unreadable message');
      worker.onmessage = ({ data }: MessageEvent<WorkerResponse>) => {
        switch (data.type) {
          case 'progress':
            this.setStatus({
              state: 'loading',
              loadedBytes: data.loadedBytes,
              totalBytes: Math.max(data.totalBytes, EMBEDDING_MODEL.downloadBytes),
            });
            break;
          case 'ready':
            this.setStatus({ state: 'ready', loadMs: data.loadMs });
            resolve(worker);
            break;
          case 'embedded':
            this.pending.get(data.requestId)?.resolve(data.vectors);
            this.pending.delete(data.requestId);
            break;
          case 'error':
            fail(data.message, data.reason);
            break;
        }
      };
      this.send(worker, { type: 'load' });
    });
    return this.ready;
  }

  private send(worker: Worker, message: WorkerRequest): void {
    worker.postMessage(message);
  }

  private setStatus(status: ModelStatus): void {
    this.status = status;
    this.listeners.forEach((listener) => listener(status));
  }

  private stop(error: Error): void {
    this.stopError ??= error;
    this.worker?.terminate();
    this.worker = null;
    for (const call of this.pending.values()) call.reject(error);
    this.pending.clear();
  }
}
