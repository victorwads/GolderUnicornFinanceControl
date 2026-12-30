import { expect, it, vi } from 'vitest';
import { createEmbedderCategoryScorer, type TextEmbedder } from './embedderCategoryScorer';

const unit = (cosine: number) => Float32Array.from([cosine, Math.sqrt(1 - cosine ** 2)]);
const vectors: Record<string, Float32Array> = { query: unit(1), close: unit(0.6), far: unit(0.1), middle: unit(0.42) };
const profiles = ['close', 'far', 'middle'].map((text) => ({ id: text, text }));
const fakeEmbedder = (): TextEmbedder & { embed: ReturnType<typeof vi.fn> } => ({
  modelId: 'onnx-community/embeddinggemma-300m-ONNX@test', embed: vi.fn(async (texts: string[]) => texts.map((text) => vectors[text])),
});

it('turns cosines into evidence and embeds each profile once', async () => {
  const embedder = fakeEmbedder();
  const scorer = createEmbedderCategoryScorer(() => embedder);
  const scores = await scorer.score('query', profiles);
  expect(scores.get('close')).toBe(1);
  expect(scores.get('far')).toBe(0);
  expect(scores.get('middle')).toBeCloseTo(0.5);
  await scorer.score('query', profiles);
  expect(embedder.embed.mock.calls.filter(([, role]) => role === 'document')).toHaveLength(1);
});

it('does not reuse vectors after the embedder is replaced', async () => {
  let embedder = fakeEmbedder();
  const scorer = createEmbedderCategoryScorer(() => embedder);
  await scorer.score('query', profiles);
  embedder = fakeEmbedder();
  await scorer.score('query', profiles);
  expect(embedder.embed).toHaveBeenCalledWith(['close', 'far', 'middle'], 'document');
});

it('gives no evidence for a model that was not measured', async () => {
  const embedder = { ...fakeEmbedder(), modelId: 'other/model@1' };
  expect((await createEmbedderCategoryScorer(() => embedder).score('query', profiles)).size).toBe(0);
  expect(embedder.embed).not.toHaveBeenCalled();
});

it('gives no evidence without an embedder and rejects when it fails or is cancelled', async () => {
  expect((await createEmbedderCategoryScorer(() => null).score('query', profiles)).size).toBe(0);
  const broken: TextEmbedder = { ...fakeEmbedder(), embed: () => Promise.reject(new Error('not loaded')) };
  await expect(createEmbedderCategoryScorer(() => broken).score('query', profiles)).rejects.toThrow('not loaded');
  await expect(createEmbedderCategoryScorer(fakeEmbedder).score('query', profiles, AbortSignal.abort())).rejects.toThrow();
});
