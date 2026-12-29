// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { VectorCipher } from './vectorStore';

const item = { namespace: 'transactions', id: 'a', hash: 'hash-1', vector: new Float32Array([0.25, -0.5, 0.75]) };
const secret = (fill: number) => new Uint8Array(32).fill(fill).buffer;

describe('VectorCipher', () => {
  it('restores the hash and the exact vector', async () => {
    const cipher = await VectorCipher.create(secret(1), 'user');
    expect(await cipher.decrypt(await cipher.encrypt('model', item))).toEqual(item);
  });

  it('stores neither the hash nor the numbers in clear', async () => {
    const cipher = await VectorCipher.create(secret(1), 'user');
    const record = await cipher.encrypt('model', item);
    const stored = Buffer.from(record.payload);
    expect(stored.includes(Buffer.from('hash-1'))).toBe(false);
    expect(stored.includes(Buffer.from(item.vector.buffer))).toBe(false);
    expect(Object.keys(record).sort()).toEqual(['id', 'iv', 'modelId', 'namespace', 'payload']);
    expect(stored.equals(Buffer.from((await cipher.encrypt('model', item)).payload))).toBe(false);
  });

  it('rejects another key, another user and swapped records', async () => {
    const cipher = await VectorCipher.create(secret(1), 'user');
    const record = await cipher.encrypt('model', item);
    expect(await (await VectorCipher.create(secret(2), 'user')).decrypt(record)).toBeNull();
    expect(await (await VectorCipher.create(secret(1), 'other')).decrypt(record)).toBeNull();
    expect(await cipher.decrypt({ ...record, id: 'b' })).toBeNull();
    expect(await cipher.decrypt({ ...record, modelId: 'other' })).toBeNull();
  });
});
