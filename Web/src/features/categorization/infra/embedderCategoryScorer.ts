import { cosineSimilarity, type Embedder } from '@features/semantic-search';
import type { CategoryProfile, SemanticCategoryScorer } from '../domain/types';

/** Cosine that means nothing and cosine that means a clear match. Specific to each model. */
interface CosineRange {
  noise: number;
  match: number;
}

/** By model repository, measured on a small synthetic set. A model that was not measured gives no evidence. */
const COSINE_RANGES: Record<string, CosineRange> = {
  'onnx-community/embeddinggemma-300m-ONNX': { noise: 0.34, match: 0.5 },
};

function cosineRangeOf({ modelId }: TextEmbedder): CosineRange | undefined {
  return COSINE_RANGES[modelId.split('@')[0]];
}

export type TextEmbedder = Pick<Embedder, 'modelId' | 'embed'>;

/**
 * Compares the description with each category profile.
 * getEmbedder runs on every call because the active embedder changes on logout; null means no semantic evidence.
 * Pass one that rejects until the user loads the model, otherwise typing would start the download.
 */
export function createEmbedderCategoryScorer(getEmbedder: () => TextEmbedder | null): SemanticCategoryScorer {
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
      const range = embedder && cosineRangeOf(embedder);
      if (!range || !profiles.length) return new Map();
      signal?.throwIfAborted();
      const profileVectors = await embedProfiles(embedder, profiles);
      signal?.throwIfAborted();
      const [query] = await embedder.embed([text], 'query');
      signal?.throwIfAborted();
      const { noise, match } = range;
      const evidence = (vector: Float32Array) => Math.min(1, Math.max(0, (cosineSimilarity(query, vector) - noise) / (match - noise)));
      return new Map(profiles.map(({ id }, index) => [id, evidence(profileVectors[index])]));
    },
  };
}
