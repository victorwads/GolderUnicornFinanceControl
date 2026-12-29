import { EMBEDDING_MODEL } from '../models/embeddingModel';

interface GpuAdapter {
  isFallbackAdapter?: boolean;
  info?: { isFallbackAdapter?: boolean };
  limits: { maxBufferSize: number; maxStorageBufferBindingSize: number };
}

/** Whether this device can really run the model, and not only whether the browser knows WebGPU. */
export async function canRunModel(): Promise<boolean> {
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<GpuAdapter | null> } }).gpu;
    const adapter = await gpu?.requestAdapter();
    // A fallback adapter is the processor pretending to be a graphics card
    if (!adapter || adapter.isFallbackAdapter || adapter.info?.isFallbackAdapter) return false;
    const { maxBufferSize, maxStorageBufferBindingSize } = adapter.limits;
    return Math.min(maxBufferSize, maxStorageBufferBindingSize) >= EMBEDDING_MODEL.largestTensorBytes;
  } catch {
    return false;
  }
}
