import { EMBEDDING_MODEL } from '../models/embeddingModel';

/** Cache Storage used by transformers.js. It holds only public files, never user data. */
const MODEL_CACHE = 'transformers-cache';

/** True when the weights are already on this device, so loading needs no large download. */
export async function isModelDownloaded(): Promise<boolean> {
  try {
    if (!(await caches.has(MODEL_CACHE))) return false;
    const { repo, revision, dtype } = EMBEDDING_MODEL;
    const weights = `/${repo}/resolve/${revision}/onnx/model_${dtype}.onnx_data`;
    const requests = await (await caches.open(MODEL_CACHE)).keys();
    return requests.some(({ url }) => url.includes(weights));
  } catch {
    return false;
  }
}

/** Frees the space of the model. The next use has to download it again. */
export async function deleteDownloadedModel(): Promise<void> {
  if (typeof caches !== 'undefined') await caches.delete(MODEL_CACHE);
}
