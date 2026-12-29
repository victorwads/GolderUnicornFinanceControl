import type { EmbeddingModelConfig } from './types';

const MODEL_CACHE = 'transformers-cache';

/**
 * Chosen over multilingual-e5-small in the Portuguese benchmark (see README.md).
 * In this repository "fp32" is the compact file: the word table is int8 and only
 * the small transformer layers are kept in fp32.
 */
export const DEFAULT_EMBEDDING_MODEL: EmbeddingModelConfig = {
  repo: 'hotchpotch/bekko-embedding-v1-a8m',
  revision: 'c721113d59a1d91b447450324f51c4b3332c924a',
  dtype: 'fp32',
  pooling: 'mean',
  dimensions: 384,
  downloadBytes: 164_500_000,
  minVectorScore: 0.2,
};

/** Smaller download, but slower and weaker in the same benchmark. */
export const E5_SMALL_EMBEDDING_MODEL: EmbeddingModelConfig = {
  repo: 'Xenova/multilingual-e5-small',
  revision: '761b726dd34fb83930e26aab4e9ac3899aa1fa78',
  dtype: 'q8',
  pooling: 'mean',
  dimensions: 384,
  downloadBytes: 135_400_000,
  minVectorScore: 0.8,
  queryPrefix: 'query: ',
  documentPrefix: 'passage: ',
};

export function modelIdOf(model: EmbeddingModelConfig): string {
  return [model.repo + '@' + model.revision, model.dtype, model.pooling].join(':');
}

/** True when the weights are already on this device, so loading needs no large download. */
export async function isModelDownloaded(model: EmbeddingModelConfig = DEFAULT_EMBEDDING_MODEL): Promise<boolean> {
  try {
    const suffix = { fp32: '', fp16: '_fp16', q8: '_quantized', q4: '_q4' }[model.dtype];
    const url = `https://huggingface.co/${model.repo}/resolve/${model.revision}/onnx/model${suffix}.onnx`;
    if (!(await caches.has(MODEL_CACHE))) return false;
    return Boolean(await (await caches.open(MODEL_CACHE)).match(url));
  } catch {
    return false;
  }
}

/** The model is public and holds no user data, so logout keeps it. This frees the space on request. */
export async function deleteDownloadedModels(): Promise<void> {
  if (typeof caches !== 'undefined') await caches.delete(MODEL_CACHE);
}
