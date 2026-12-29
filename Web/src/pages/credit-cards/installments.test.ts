import { describe, expect, it } from 'vitest';
import { splitInstallments } from './installments';

describe('splitInstallments', () => {
  it.each([
    [100, 3, [33.34, 33.33, 33.33]],
    [200, 3, [66.67, 66.67, 66.66]],
    [0.03, 2, [0.02, 0.01]],
    [19.99, 1, [19.99]],
    [-10, 3, [-3.34, -3.33, -3.33]],
  ])('splits %d in %i', (total, count, expected) => {
    expect(splitInstallments(total, count)).toEqual(expected);
  });

  it('always sums exactly to the total in cents', () => {
    for (let count = 1; count <= 24; count++) {
      for (const total of [0.24, 1.01, 99.99, 1234.56, 8.29 * 7]) {
        const cents = splitInstallments(total, count).reduce((sum, value) => sum + Math.round(value * 100), 0);
        expect(cents).toBe(Math.round(total * 100));
      }
    }
  });
});
