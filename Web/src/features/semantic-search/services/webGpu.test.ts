import { afterEach, describe, expect, it, vi } from 'vitest';
import { canRunModel } from './webGpu';

const GB = 2 ** 30;
const limits = { maxBufferSize: GB, maxStorageBufferBindingSize: GB };
const withAdapter = (requestAdapter: () => Promise<unknown>) => vi.stubGlobal('navigator', { gpu: { requestAdapter } });

afterEach(() => { vi.unstubAllGlobals(); });

describe('canRunModel', () => {
  it('accepts a real adapter with enough memory per buffer', async () => {
    withAdapter(async () => ({ limits, info: {} }));
    expect(await canRunModel()).toBe(true);
  });

  it.each([
    ['there is no adapter', async () => null],
    ['the adapter is emulated', async () => ({ limits, info: { isFallbackAdapter: true } })],
    ['a buffer cannot hold the word table', async () => ({ limits: { ...limits, maxStorageBufferBindingSize: 2 ** 26 } })],
    ['the request fails', async () => { throw new Error('blocked'); }],
  ])('refuses when %s', async (_, requestAdapter) => {
    withAdapter(requestAdapter);
    expect(await canRunModel()).toBe(false);
  });

  it('refuses a browser without WebGPU', async () => {
    vi.stubGlobal('navigator', {});
    expect(await canRunModel()).toBe(false);
  });
});
