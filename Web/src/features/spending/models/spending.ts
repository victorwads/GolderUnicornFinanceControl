import type { MonthKey } from "@utils/FinancialMonthPeriod";

/**
 * What one financial month spent and received, in cents so that months can be added up exactly.
 * Categories are kept by id: how they are named and nested is decided when it is shown.
 */
export interface MonthSpending {
  /** Net expense by category id; "" is without category. Refunds lower it, even below zero. */
  expenses: Record<string, number>;
  income: number;
  /** Account entries not paid yet, which are not counted above. */
  unpaidExpense: number;
  unpaidIncome: number;
  /** Entries that could not be decrypted, so their amounts are unknown. */
  unreadable: number;
}

export interface MonthResult {
  spending: MonthSpending;
  /** False when part of the month is not on this device and could not be read. */
  complete: boolean;
  /** Part of the month is not on this device, unlike what is here and cannot be decrypted. */
  missing: boolean;
}

/** Where a month comes from: today from its entries, later from a saved consolidation. */
export interface MonthSpendingSource {
  getMonth(month: MonthKey): Promise<MonthResult>;
}
