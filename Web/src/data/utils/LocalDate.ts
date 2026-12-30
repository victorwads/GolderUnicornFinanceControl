const LOCAL_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?$/;

/**
 * Parses `YYYY-MM-DD`, `YYYY-MM-DDTHH:mm` or `YYYY-MM-DDTHH:mm:ss` in the local timezone.
 * A date without time is local midnight. Malformed or impossible values return undefined.
 */
export function parseLocalDate(value: string): Date | undefined {
  const match = LOCAL_DATE.exec(value);
  if (!match) return undefined;

  const [year, month, day, hours, minutes, seconds] = match.slice(1).map((part) => Number(part ?? 0));
  if (hours > 23 || minutes > 59 || seconds > 59) return undefined;

  // setFullYear also accepts years below 100, sent by date inputs while the year is typed.
  const date = new Date(2000, 0, 1, hours, minutes, seconds);
  date.setFullYear(year, month - 1, day);
  const isSameDay = date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
  return isSameDay ? date : undefined;
}

/** Formats the local day as `YYYY-MM-DD`, the format used by date inputs. */
export function toDateInputValue(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** Reads a date input, keeping the original date and time when the day did not change. */
export function resolveEditedDate(value: string, original?: Date): Date | undefined {
  if (original && toDateInputValue(original) === value) return original;
  return parseLocalDate(value);
}

/** Next monthly dates from today on. Shorter months use their last day. */
export function nextMonthlyOccurrences(day: number, count: number, today: Date = new Date()): Date[] {
  const inMonth = (offset: number) => {
    const lastDay = new Date(today.getFullYear(), today.getMonth() + offset + 1, 0).getDate();
    return new Date(today.getFullYear(), today.getMonth() + offset, Math.min(day, lastDay));
  };
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const firstOffset = inMonth(0) < startOfToday ? 1 : 0;
  return Array.from({ length: count }, (_, index) => inMonth(firstOffset + index));
}
