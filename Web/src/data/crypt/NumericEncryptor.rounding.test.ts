import { describe, expect, it } from 'vitest';
import NumericEncryptor from './NumericEncryptor';

const hash = Array.from({ length: 64 }, (_, i) => (i % 16).toString(16)).join('');
const encryptor = new NumericEncryptor(hash);
const roundTrip = (value: number) => encryptor.decrypt(encryptor.encrypt(value));

/** Counts instead of asserting per value: a million expect() calls would take minutes. */
function countChanged(decimals: number, limit: number): number {
  const scale = 10 ** decimals;
  let changed = 0;
  for (let i = -limit * scale; i <= limit * scale; i++) {
    const value = i / scale;
    // === treats -0 and 0 as equal
    if (!(roundTrip(value) === value)) changed++;
  }
  return changed;
}

describe('NumericEncryptor rounding', () => {
  it('keeps every value with cents, positive and negative', () => {
    expect(countChanged(2, 2_500)).toBe(0);
  }, 30_000);

  it('keeps every value with three decimals', () => {
    expect(countChanged(3, 250)).toBe(0);
  }, 30_000);

  it('keeps the values that were changed before', () => {
    expect([2.01, 4.02, -2.01, 1_234_567.89, 0.1 + 0.2].map(roundTrip)).toEqual([2.01, 4.02, -2.01, 1_234_567.89, 0.3]);
  });

  it('accepts zero with either sign', () => {
    expect(roundTrip(0)).toBe(0);
    expect(roundTrip(-0)).toBe(0);
    expect(roundTrip(-0.0001)).toBe(0);
  });

  it('refuses values it cannot represent, on both sides', () => {
    expect(() => encryptor.encrypt(1e16)).toThrow('exceeds safe integer limit');
    expect(() => encryptor.encrypt(-1e16)).toThrow('exceeds safe integer limit');
    expect(() => encryptor.encrypt(-1e13 - 0.5)).toThrow('exceeds safe integer limit');
  });
});
