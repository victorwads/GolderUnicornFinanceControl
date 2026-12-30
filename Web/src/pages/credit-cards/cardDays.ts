/**
 * Closing and due days: a day of a month, from 1 to 31. Shorter months use their last day, as the
 * invoice rule does.
 */
export function isCardDay(day: number): boolean {
  return Number.isInteger(day) && day >= 1 && day <= 31;
}
