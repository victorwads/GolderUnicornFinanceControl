import type { AccountsRegistry, InvoiceTransaction } from "@models";
import FinancialMonthPeriod, { Month } from "@utils/FinancialMonthPeriod";
import TimelineService from "./TimelineService";
import AccountsRepository from "../repositories/AccountsRepository";

/** Balance changes of one account, accumulated up to each financial month that has entries. */
interface AccountHistory {
  months: number[];
  accumulated: number[];
}

interface BalanceCache {
  /** Financial month settings the months were computed with: they can change at runtime. */
  periodKey: string;
  accounts: Map<string, AccountHistory>;
}

/** Amounts are added as integer thousandths, so floating point errors do not accumulate. */
const PRECISION = 1000;
const toUnits = (value: number) => Math.round(value * PRECISION);
const toMonthIndex = ({ year, month }: Month) => year * 12 + month;

export class BalanceService {
  private cache: BalanceCache | null = null;

  constructor(
    private accounts: AccountsRepository,
    private timeline: TimelineService,
    public readonly period = new FinancialMonthPeriod(1)
  ) {}

  /** Balance at the end of the financial month that contains the date. */
  getBalance(accountIds: string|string[] = [], date: Date = new Date()): number {
    const ids = Array.isArray(accountIds) ? accountIds : [accountIds];
    const histories = this.getHistories();
    // Without a filter, entries of archived accounts are ignored, as in the timeline.
    const historyIds = ids.length > 0
      ? ids
      : [...histories.keys()].filter(id => !this.accounts.getLocalById(id)?.archived);

    const month = toMonthIndex(this.period.getMonthForDate(date));
    const units = historyIds.reduce(
      (acc, id) => acc + this.getAccumulated(histories.get(id), month),
      this.getInitialBalance(ids)
    );
    return units / PRECISION;
  }

  getTotalBalance(date: Date = new Date()): number {
    const accountIds = this.getAccountsIncludedInTotal();
    if (accountIds.length === 0) {
      return 0;
    }

    return this.getBalance(accountIds, date);
  }

  /**
   * Everything is rebuilt, in a single pass, on the next read. An edited entry may also
   * leave another month or account, so the date alone does not tell what is still valid.
   */
  invalidateFrom(_date?: Date): void {
    this.reset();
  }

  reset(): void {
    this.cache = null;
  }

  private getAccountsIncludedInTotal(): string[] {
    return this.accounts
      .getCache()
      .filter(account => account.includeInTotal)
      .map(account => account.id);
  }

  private getInitialBalance(accountIds: string[]): number {
    const ids = accountIds.length > 0 ? accountIds : this.accounts.getCache().map(a => a.id);
    return ids.reduce((acc, id) => acc + toUnits(this.accounts.getLocalById(id)?.initialBalance || 0), 0);
  }

  private getAccumulated(history: AccountHistory | undefined, month: number): number {
    if (!history) return 0;
    let index = history.months.length - 1;
    while (index >= 0 && !(history.months[index] <= month)) index--;
    return history.accumulated[index] ?? 0;
  }

  private getHistories(): Map<string, AccountHistory> {
    const periodKey = `${this.period.getCutOffDay()}-${this.period.getDisplayType()}`;
    if (this.cache?.periodKey !== periodKey) {
      this.cache = { periodKey, accounts: this.buildHistories() };
    }
    return this.cache.accounts;
  }

  private buildHistories(): Map<string, AccountHistory> {
    const totals = new Map<string, Map<number, number>>();
    for (const { registry } of this.timeline.getAccountItems({ paid: true, light: true, showArchived: true })) {
      const { accountId, date, value } = registry as AccountsRegistry | InvoiceTransaction;
      // Skips missing and invalid dates, and 1970-01-01: imported invoices without a payment date.
      if (!date?.getTime()) continue;

      let account = totals.get(accountId);
      if (!account) totals.set(accountId, account = new Map());
      const month = toMonthIndex(this.period.getMonthForDate(date));
      account.set(month, (account.get(month) ?? 0) + toUnits(value));
    }

    return new Map([...totals].map(([accountId, byMonth]) => {
      const months = [...byMonth.keys()].sort((a, b) => a - b);
      let sum = 0;
      return [accountId, { months, accumulated: months.map(month => (sum += byMonth.get(month)!)) }];
    }));
  }
}
