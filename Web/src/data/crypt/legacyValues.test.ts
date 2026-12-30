import { webcrypto } from 'crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import Encryptor from './Encryptor';
import NumericEncryptor from './NumericEncryptor';

/**
 * Written by the code before the rounding fix (commit 6af2bfe).
 * Do not regenerate: these stand for what is already stored, truncated values included.
 */
const STORED: [string, number, unknown][] = [
  ["legacy password",55296,0],
  ["legacy password",55300,1],
  ["legacy password",55292,-1],
  ["legacy password",63333,2.009],
  ["legacy password",47261,-2.009],
  ["legacy password",71373,4.019],
  ["legacy password",4993537,1234.56],
  ["legacy password",-4882943,-1234.56],
  ["legacy password",55301,0.001],
  ["legacy password",21800681,5436.346],
  ["legacy password",400000055257,99999999.99],
  ["legacy password",63400,2026],
  ["legacy password",408213098250,true],
  ["legacy password",421332077794,false],
  ["legacy password",7039748215791,{"date":"2025-10-08T15:24:00.123Z"}],
  ["legacy password",-1262476744701,{"date":"1960-01-01T00:00:00.000Z"}],
  ["uid-1",29696,0],
  ["uid-1",29700,1],
  ["uid-1",29692,-1],
  ["uid-1",37733,2.009],
  ["uid-1",21661,-2.009],
  ["uid-1",45773,4.019],
  ["uid-1",4967937,1234.56],
  ["uid-1",-4908543,-1234.56],
  ["uid-1",29701,0.001],
  ["uid-1",21775081,5436.346],
  ["uid-1",400000029657,99999999.99],
  ["uid-1",37800,2026],
  ["uid-1",501607372462,true],
  ["uid-1",518937964798,false],
  ["uid-1",7039748190191,{"date":"2025-10-08T15:24:00.123Z"}],
  ["uid-1",-1262476770301,{"date":"1960-01-01T00:00:00.000Z"}],
];
const STORED_DOCUMENT = {
  "name": "$OQvEdBJ8TLFG2OOyL:5HOFzP70byRshNCN3vqsHpaJYdYFQAw9",
  "value": 5297,
  "tags": [
    "$OCYBq7UbL/dpGrGn6:Naf1X4DTjjTirbDU+b6hUSg="
  ],
  "nested": {
    "ok": 397660948510,
    "encrypted": 1
  },
  "encrypted": 1
};

beforeAll(() => {
  if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
});

describe('values already stored', () => {
  it.each(STORED)('%s: %d is still read as %j', async (pass, stored, expected) => {
    const { hex } = await Encryptor.createHash(pass);
    const value = new NumericEncryptor(hex).decrypt(stored);
    expect(value instanceof Date ? { date: value.toISOString() } : value).toEqual(expected);
  });

  it('reads a whole document', async () => {
    const encryptor = new Encryptor(1);
    await encryptor.initWithPass('legacy password');
    expect(await encryptor.decrypt(STORED_DOCUMENT)).toEqual({ name: 'Conta é', value: -12.5, tags: ['a'], nested: { ok: true } });
  });
});
