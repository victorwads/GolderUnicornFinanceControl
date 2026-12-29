/**
 * The only model, and only with WebGPU: without it, each text takes too long to prepare a
 * whole history. Changing any field that affects the vectors changes the id below, and the
 * index is rebuilt.
 */
export const EMBEDDING_MODEL = {
  repo: 'onnx-community/embeddinggemma-300m-ONNX',
  /** Pinned, so that the weights and the vectors cannot change silently. */
  revision: '5090578d9565bb06545b4552f76e6bc2c93e4a66',
  dtype: 'q4',
  /** The model has 768 and was trained so that the first ones can be used alone. */
  dimensions: 512,
  maxTokens: 2048,
  queryPrefix: 'task: search result | query: ',
  documentPrefix: 'title: none | text: ',
  /** Weights, tokenizer and configuration. */
  downloadBytes: 218_700_000,
  /** The word table, which has to fit in a single GPU buffer. */
  largestTensorBytes: 100_663_296,
  termsName: 'Gemma Terms of Use',
  termsUrl: 'https://ai.google.dev/gemma/terms',
} as const;

export const EMBEDDING_MODEL_ID =
  `${EMBEDDING_MODEL.repo}@${EMBEDDING_MODEL.revision}:${EMBEDDING_MODEL.dtype}:${EMBEDDING_MODEL.dimensions}`;

/** Unrelated Portuguese texts reach about 0.29, and clear matches start near 0.3. */
const UNRELATED_COSINE = 0.29;
const CLEAR_COSINE = 0.4;

/** Turns a cosine of this model into 0..1, where 0 means unrelated. */
export function relevanceOf(cosine: number): number {
  return Math.min(1, Math.max(0, (cosine - UNRELATED_COSINE) / (CLEAR_COSINE - UNRELATED_COSINE)));
}
