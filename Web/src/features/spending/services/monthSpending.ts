import { INTERNAL_CATEGORY_IDS, toSignedValue, type AccountsRegistry, type CreditCardRegistry } from "@models";
import { isTransferSide } from "@features/record-deletion/services/recordRules";

import type { MonthSpending } from "../models/spending";

export const emptySpending = (): MonthSpending => (
  { expenses: {}, income: 0, unpaidExpense: 0, unpaidIncome: 0, unreadable: 0 }
);

const toCents = (value: number) => Math.round(value * 100);

function add(expenses: Record<string, number>, categoryId: string, cents: number): void {
  expenses[categoryId] = (expenses[categoryId] ?? 0) + cents;
}

/**
 * Totals of the entries of one financial month. Only real spending: transfers and invoice payments
 * are not, and recurrences count once they become entries. Card purchases count on their date.
 */
export function computeMonthSpending(accountEntries: AccountsRegistry[], cardEntries: CreditCardRegistry[]): MonthSpending {
  const result = emptySpending();
  for (const entry of [...accountEntries, ...cardEntries]) {
    if (entry._deletedAt) continue;
    if ((entry as { encrypted?: unknown }).encrypted) {
      result.unreadable++;
      continue;
    }
    if (isTransferSide(entry) || INTERNAL_CATEGORY_IDS.includes(entry.categoryId ?? "")) continue;

    // Negative is money spent, for accounts and cards alike
    const cents = toCents(toSignedValue(entry));
    const isCard = "cardId" in entry;
    if (isCard) add(result.expenses, entry.categoryId ?? "", -cents);
    else if (!entry.paid) {
      if (cents < 0) result.unpaidExpense -= cents;
      else result.unpaidIncome += cents;
    } else if (cents < 0) add(result.expenses, entry.categoryId ?? "", -cents);
    else result.income += cents;
  }
  return result;
}

export function addSpending(total: MonthSpending, month: MonthSpending): MonthSpending {
  const expenses = { ...total.expenses };
  for (const [categoryId, cents] of Object.entries(month.expenses)) add(expenses, categoryId, cents);
  return {
    expenses,
    income: total.income + month.income,
    unpaidExpense: total.unpaidExpense + month.unpaidExpense,
    unpaidIncome: total.unpaidIncome + month.unpaidIncome,
    unreadable: total.unreadable + month.unreadable,
  };
}
