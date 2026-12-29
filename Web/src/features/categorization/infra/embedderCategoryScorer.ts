import { cosineSimilarity } from '@features/semantic-search/hybridRanking';
import type { Embedder } from '@features/semantic-search/types';
import type { CategoryProfile, SemanticCategoryScorer } from '../domain/types';

/** Cosine that means nothing and cosine that means a clear match. Specific to each model. */
export interface CosineRange {
  noise: number;
  match: number;
}

/**
 * For bekko-embedding-v1-a8m. Unrelated descriptions reach about 0.33 and clear matches start near 0.4,
 * measured on a small synthetic set. Review it when the default model changes.
 */
export const DEFAULT_COSINE_RANGE: CosineRange = { noise: 0.28, match: 0.48 };

export type TextEmbedder = Pick<Embedder, 'modelId' | 'embed'>;

/**
 * Compares the description with each category profile.
 * getEmbedder runs on every call because the active embedder changes on logout; null means no semantic evidence.
 * Pass one that rejects until the user loads the model, otherwise typing would start the download.
 */
export function createEmbedderCategoryScorer(
  getEmbedder: () => TextEmbedder | null, { noise, match }: CosineRange = DEFAULT_COSINE_RANGE,
): SemanticCategoryScorer {
  // Weak keys drop the vectors of an embedder as soon as it is replaced.
  const cache = new WeakMap<TextEmbedder, { modelId: string; vectorsByText: Map<string, Float32Array> }>();

  function vectorsOf(embedder: TextEmbedder): Map<string, Float32Array> {
    const cached = cache.get(embedder);
    if (cached?.modelId === embedder.modelId) return cached.vectorsByText;
    const vectorsByText = new Map<string, Float32Array>();
    cache.set(embedder, { modelId: embedder.modelId, vectorsByText });
    return vectorsByText;
  }

  async function embedProfiles(embedder: TextEmbedder, profiles: CategoryProfile[]): Promise<Float32Array[]> {
    const vectorsByText = vectorsOf(embedder);
    const missing = [...new Set(profiles.map(({ text }) => text))].filter((text) => !vectorsByText.has(text));
    const vectors = missing.length ? await embedder.embed(missing, 'document') : [];
    missing.forEach((text, index) => vectorsByText.set(text, vectors[index]));
    return profiles.map(({ text }) => vectorsByText.get(text)!);
  }

  return {
    async score(text, profiles, signal) {
      const embedder = getEmbedder();
      if (!embedder || !profiles.length) return new Map();
      signal?.throwIfAborted();
      const profileVectors = await embedProfiles(embedder, profiles);
      signal?.throwIfAborted();
      const [query] = await embedder.embed([text], 'query');
      signal?.throwIfAborted();
      const evidence = (vector: Float32Array) => Math.min(1, Math.max(0, (cosineSimilarity(query, vector) - noise) / (match - noise)));
      return new Map(profiles.map(({ id }, index) => [id, evidence(profileVectors[index])]));
    },
  };
}
