import { describe, expect, it, vi } from 'vitest';
import { EMBEDDING_MODEL } from '../models/embeddingModel';
import { WorkerEmbedder, type WorkerRequest, type WorkerResponse } from './workerEmbedder';

class FakeWorker {
  onmessage: ((event: { data: WorkerResponse }) => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;
  terminated = false;
  texts: string[] = [];

  constructor(private readonly loadResponse: WorkerResponse) {}

  postMessage(request: WorkerRequest) {
    queueMicrotask(() => {
      if (request.type === 'load') this.emit(this.loadResponse);
      else this.answer(request);
    });
  }

  emit(data: WorkerResponse) {
    this.onmessage?.({ data });
  }

  terminate() {
    this.terminated = true;
  }

  private answer({ requestId, texts }: Extract<WorkerRequest, { type: 'embed' }>) {
    this.texts.push(...texts);
    if (texts.some((text) => text.includes('hang'))) return;
    this.emit({ type: 'embedded', requestId, vectors: texts.map(() => new Float32Array([1])) });
  }
}

function setup(loadResponse: WorkerResponse = { type: 'ready', loadMs: 1 }) {
  const workers: FakeWorker[] = [];
  const embedder = new WorkerEmbedder(() => {
    const worker = new FakeWorker(loadResponse);
    workers.push(worker);
    return worker as unknown as Worker;
  });
  return { workers, embedder };
}

describe('WorkerEmbedder', () => {
  it('creates one worker, only on first use, and adds the task prefixes', async () => {
    const { workers, embedder } = setup();
    expect(workers).toHaveLength(0);
    await Promise.all([embedder.embed(['a'], 'query'), embedder.embed(['b'], 'document')]);
    expect(workers).toHaveLength(1);
    expect(workers[0].texts).toEqual(['task: search result | query: a', 'title: none | text: b']);
  });

  it('fails for good when the model cannot start', async () => {
    const { workers, embedder } = setup({ type: 'error', message: 'offline', reason: 'error' });
    await expect(embedder.load()).rejects.toThrow('offline');
    await expect(embedder.load()).rejects.toThrow('offline');
    await expect(embedder.embed(['a'], 'query')).rejects.toThrow('offline');
    expect(workers).toHaveLength(1);
    expect(workers[0].terminated).toBe(true);
    expect(embedder.status).toMatchObject({ state: 'failed', reason: 'error' });
  });

  it('rejects pending calls and does not restart when the graphics device is lost', async () => {
    const { workers, embedder } = setup();
    await embedder.load();
    const waiting = expect(embedder.embed(['hang'], 'query')).rejects.toThrow('lost');
    await vi.waitFor(() => expect(workers[0].texts).toHaveLength(1));
    workers[0].emit({ type: 'error', message: 'device lost', reason: 'gpu-lost' });
    await waiting;
    expect(embedder.status).toMatchObject({ state: 'failed', reason: 'gpu-lost' });
    await expect(embedder.embed(['a'], 'query')).rejects.toThrow('lost');
    expect(workers).toHaveLength(1);
  });

  it('stops when disposed', async () => {
    const { workers, embedder } = setup();
    await embedder.load();
    const waiting = expect(embedder.embed(['hang'], 'query')).rejects.toThrow('disposed');
    await vi.waitFor(() => expect(workers[0].texts).toHaveLength(1));
    embedder.dispose();
    await waiting;
    expect(workers[0].terminated).toBe(true);
    await expect(embedder.load()).rejects.toThrow('disposed');
  });

  it('publishes download progress', async () => {
    const { workers, embedder } = setup();
    const seen: unknown[] = [];
    embedder.subscribe((status) => seen.push(status));
    const loading = embedder.load();
    workers[0].emit({ type: 'progress', loadedBytes: 5, totalBytes: 10 });
    await loading;
    expect(seen).toContainEqual({ state: 'loading', loadedBytes: 5, totalBytes: EMBEDDING_MODEL.downloadBytes });
  });
});
