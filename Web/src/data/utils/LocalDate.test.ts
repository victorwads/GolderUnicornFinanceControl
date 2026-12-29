import { describe, expect, it } from 'vitest';
import { nextMonthlyOccurrences, parseLocalDate, resolveEditedDate, toDateInputValue } from './LocalDate';

process.env.TZ = 'America/Sao_Paulo';

describe('LocalDate in America/Sao_Paulo', () => {
  it('runs in the Brazilian timezone', () => {
    expect(new Date(2026, 0, 1).getTimezoneOffset()).toBe(180);
  });

  it('parses dates in local time, with midnight as the default', () => {
    expect(parseLocalDate('2026-03-01')).toEqual(new Date(2026, 2, 1));
    expect(parseLocalDate('2026-01-01T00:30')).toEqual(new Date(2026, 0, 1, 0, 30));
    expect(parseLocalDate('2024-02-29T23:59:58')).toEqual(new Date(2024, 1, 29, 23, 59, 58));
  });

  it.each([
    '', '2026-02-29', '2026-02-30', '2026-13-01', '2026-00-10', '01/02/2026',
    '2026-03-01T24:00', '2026-03-01T10:60', '2026-03-01T10', '2026-03-01T10:00:00Z',
  ])('rejects %j', (value) => {
    expect(parseLocalDate(value)).toBeUndefined();
  });

  it('formats the local day, including late at night', () => {
    expect(toDateInputValue(new Date(2026, 11, 31, 23, 30))).toBe('2026-12-31');
    expect(toDateInputValue(parseLocalDate('2026-12-31')!)).toBe('2026-12-31');
  });

  it('keeps the original time when the day was not edited', () => {
    const original = new Date(2026, 2, 1, 14, 35);
    expect(resolveEditedDate('2026-03-01', original)).toBe(original);
    expect(resolveEditedDate('2026-03-02', original)).toEqual(new Date(2026, 2, 2));
    expect(resolveEditedDate('2026-03-02')).toEqual(new Date(2026, 2, 2));
    expect(resolveEditedDate('')).toBeUndefined();
  });
});

describe('nextMonthlyOccurrences', () => {
  it('starts today when the day matches and otherwise in the next month', () => {
    expect(nextMonthlyOccurrences(29, 2, new Date(2026, 11, 29, 18))).toEqual([new Date(2026, 11, 29), new Date(2027, 0, 29)]);
    expect(nextMonthlyOccurrences(5, 2, new Date(2026, 11, 29))).toEqual([new Date(2027, 0, 5), new Date(2027, 1, 5)]);
  });

  it('uses the last day of shorter months', () => {
    expect(nextMonthlyOccurrences(31, 3, new Date(2026, 0, 31))).toEqual([new Date(2026, 0, 31), new Date(2026, 1, 28), new Date(2026, 2, 31)]);
  });
});
