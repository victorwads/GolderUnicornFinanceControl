import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_EMBEDDING_MODEL, E5_SMALL_EMBEDDING_MODEL } from './models';
import type { EmbeddingDevice } from './types';
import { WorkerEmbedder, type WorkerRequest, type WorkerResponse } from './workerEmbedder';

class FakeWorker {
  onmessage: ((event: { data: WorkerResponse }) => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;
  terminated = false;
  device: EmbeddingDevice | null = null;
  texts: string[] = [];

  constructor(private readonly failOn: (device: EmbeddingDevice) => boolean) {}

  postMessage(request: WorkerRequest) {
    queueMicrotask(() => {
      if (request.type === 'load') {
        this.device = request.device;
        this.emit(this.failOn(request.device) ? { type: 'error', message: 'no ' + request.device } : { type: 'ready', loadMs: 1 });
      } else if (!this.terminated) {
        this.texts.push(...request.texts);
        if (request.texts.some((text) => text.includes('hang'))) return;
        this.emit({ type: 'embedded', requestId: request.requestId, vectors: request.texts.map(() => new Float32Array([1])) });
      }
    });
  }

  emit(data: WorkerResponse) {
    this.onmessage?.({ data });
  }

  terminate() {
    this.terminated = true;
  }
}

function setup(failOn: (device: EmbeddingDevice) => boolean, retryAfterMs = 1000, model = DEFAULT_EMBEDDING_MODEL) {
  const workers: FakeWorker[] = [];
  const createWorker = vi.fn(() => {
    const worker = new FakeWorker(failOn);
    workers.push(worker);
    return worker as unknown as Worker;
  });
  return { workers, embedder: new WorkerEmbedder({ model, createWorker, retryAfterMs, detectDevice: async () => 'webgpu' }) };
}

describe('WorkerEmbedder', () => {
  it('creates one worker, only on first use, and adds the model prefixes', async () => {
    const { workers, embedder } = setup(() => false, 1000, E5_SMALL_EMBEDDING_MODEL);
    expect(workers).toHaveLength(0);
    await Promise.all([embedder.embed(['a'], 'query'), embedder.embed(['b'], 'document')]);
    expect(workers).toHaveLength(1);
    expect(workers[0].texts).toEqual(['query: a', 'passage: b']);
  });

  it('uses a fresh WASM worker when WebGPU fails', async () => {
    const { workers, embedder } = setup((device) => device === 'webgpu');
    await embedder.load();
    expect(workers.map((worker) => [worker.device, worker.terminated])).toEqual([['webgpu', true], ['wasm', false]]);
    expect(embedder.status).toMatchObject({ state: 'ready', device: 'wasm', webgpuError: 'no webgpu' });
  });

  it('reports failure, waits before retrying and then recovers', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      let offline = true;
      const { workers, embedder } = setup(() => offline);
      await expect(embedder.embed(['a'], 'query')).rejects.toThrow('no wasm');
      expect(embedder.status.state).toBe('failed');
      await expect(embedder.embed(['a'], 'query')).rejects.toThrow('no wasm');
      expect(workers).toHaveLength(2);
      offline = false;
      vi.setSystemTime(Date.now() + 1001);
      expect(await embedder.embed(['a'], 'query')).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects pending calls when the worker crashes or is disposed', async () => {
    const { workers, embedder } = setup(() => false);
    await embedder.load();
    const crashed = embedder.embed(['hang'], 'query');
    const crashResult = expect(crashed).rejects.toThrow('boom');
    await Promise.resolve();
    workers[0].onerror?.({ message: 'boom' });
    await crashResult;
    expect(embedder.status.state).toBe('failed');

    const other = setup(() => false);
    await other.embedder.load();
    const waiting = expect(other.embedder.embed(['hang'], 'query')).rejects.toThrow('disposed');
    await Promise.resolve();
    other.embedder.dispose();
    await waiting;
    await expect(other.embedder.load()).rejects.toThrow('disposed');
  });

  it('publishes download progress', async () => {
    const { workers, embedder } = setup(() => false);
    const seen: unknown[] = [];
    embedder.subscribe((status) => seen.push(status));
    const loading = embedder.load();
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    workers[0].emit({ type: 'progress', loadedBytes: 5, totalBytes: 10 });
    await loading;
    expect(seen).toContainEqual({ state: 'loading', loadedBytes: 5, totalBytes: DEFAULT_EMBEDDING_MODEL.downloadBytes });
  });
});
