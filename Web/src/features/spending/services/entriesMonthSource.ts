import type { Repositories } from "@repositories";
import { Month, type MonthKey } from "@utils/FinancialMonthPeriod";
import type FinancialMonthPeriod from "@utils/FinancialMonthPeriod";

import type { MonthSpendingSource } from "../models/spending";
import { computeMonthSpending } from "./monthSpending";

/** Computes a month from its own entries: reads that month and no other. */
export function entriesMonthSource(repositories: Repositories, period: FinancialMonthPeriod): MonthSpendingSource {
  return {
    async getMonth(key: MonthKey) {
      const range = period.getMonthPeriod(Month.fromKey(key));
      const sources = [repositories.accountTransactions, repositories.creditCardsTransactions] as const;
      // Keeps the month in memory while it is being added up
      const releases = sources.map((source) => source.hold(range));
      try {
        const results = await Promise.all(sources.map((source) => source.loadPeriod(range)));
        const inMonth = <Entry extends { date?: Date }>(entries: Entry[]) => (
          entries.filter(({ date }) => date && date >= range.start && date <= range.end)
        );
        const spending = computeMonthSpending(
          inMonth(repositories.accountTransactions.getCache()),
          inMonth(repositories.creditCardsTransactions.getCache()),
        );
        const missing = results.some(({ complete }) => !complete);
        return { spending, missing, complete: !missing && spending.unreadable === 0 };
      } finally {
        releases.forEach((release) => release());
      }
    },
  };
}
