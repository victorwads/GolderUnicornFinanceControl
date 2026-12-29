/** Inclusive on both ends, as in FinancialMonthPeriod. */
export interface DateRange {
  start: Date;
  end: Date;
}

/** A period the server has already sent completely to this device. In milliseconds. */
export interface CoveredRange {
  start: number;
  end: number;
}

/** Limits of what can be asked: beyond them the encrypted dates do not fit in a number. */
export const FIRST_DATE = new Date(-60_000_000_000_000);
export const LAST_DATE = new Date(120_000_000_000_000);
/** Key of the change count of all the months together, among the ones of each month. */
export const EVERY_MONTH = "*";
export const ALL_TIME: DateRange = { start: FIRST_DATE, end: LAST_DATE };

export const contains = ({ start, end }: DateRange, date: unknown): boolean =>
  date instanceof Date && date >= start && date <= end;

/** Adds a period, joining the ones that touch it. */
export function addRange(covered: CoveredRange[], { start, end }: DateRange): CoveredRange[] {
  const added = { start: start.getTime(), end: end.getTime() };
  const apart: CoveredRange[] = [];
  for (const range of covered) {
    if (range.end + 1 < added.start || range.start > added.end + 1) {
      apart.push(range);
    } else {
      added.start = Math.min(added.start, range.start);
      added.end = Math.max(added.end, range.end);
    }
  }
  return [...apart, added].sort((a, b) => a.start - b.start);
}

/** What is not covered of a period, in order. */
export function findMissing(covered: CoveredRange[], { start, end }: DateRange): DateRange[] {
  const missing: DateRange[] = [];
  let from = start.getTime();
  const until = end.getTime();
  for (const range of covered) {
    if (range.end < from) continue;
    if (range.start > until) break;
    if (range.start > from) missing.push({ start: new Date(from), end: new Date(range.start - 1) });
    from = range.end + 1;
  }
  if (from <= until) missing.push({ start: new Date(from), end: new Date(until) });
  return missing;
}
