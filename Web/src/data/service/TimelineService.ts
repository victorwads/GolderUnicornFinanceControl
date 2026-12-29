import { CreditCard, CreditCardInvoice, InvoiceTransaction, RegistryWithDetails } from "@models";
import { Repositories } from "@repositories";
import FinancialMonthPeriod from "../utils/FinancialMonthPeriod";
import searchScore from "../utils/SearchScore";

export interface TimelineFilterPeriod {
  start: Date;
  end: Date;
}

export interface TimelineFilterParams {
  period?: TimelineFilterPeriod;
  categoryIds?: string[];
  tags?: string[];
  showArchived?: boolean;
  accountIds?: string[];
  limit?: number;
  paid?: boolean;
  light?: boolean;
  search?: string;
}

export default class TimelineService {

  constructor(
    private repositories: Repositories,
    public readonly period = new FinancialMonthPeriod(1)
  ) {}

  public getFirstRegistryDate(): Date {
    const accountsRegistry = this.repositories.accountTransactions.firstRegistryDate;
    const invoicesRegistry = new Date() // this.repositories.creditCardsInvoices.firstRegistryDate;
    return accountsRegistry < invoicesRegistry ? accountsRegistry : invoicesRegistry;
  }

  public getAccountItems({
    period: periodData,
    categoryIds = [],
    tags = [],
    accountIds = [],
    limit,
    showArchived = false,
    light = false,
    paid,
    search
  }: TimelineFilterParams = {}): RegistryWithDetails[] {
    const { accounts, categories, accountTransactions: accountRegistries, creditCards, creditCardsInvoices } = this.repositories;
    const period = periodData && TimelineFilterPeriodImpl.fromData(periodData);

    const debit = accountRegistries.getCache()
      .filter(r => 
        // Paid
        (paid === undefined || r.paid === paid) &&
        // Period
        (!period || period.contains(r.date)) &&
        // Categories
        (categoryIds.length === 0 || (r.categoryId && categoryIds.includes(r.categoryId))) &&
        // Tags
        (tags.length === 0 || tags.every((tag) => r.tags?.includes(tag))) &&
        // Accounts
        (
          (accountIds.length === 0 && (showArchived || !accounts.getLocalById(r.accountId)?.archived)) ||
          accountIds.includes(r.accountId)
        )
      )
      .map<RegistryWithDetails>((registry) => ({
        registry,
        category: light ? undefined : categories.getLocalById(registry.categoryId),
        sourceName: accounts.getLocalById(registry.accountId)?.name || 'Unknown Source',
      }));

    const credit = categoryIds.length === 0 || categoryIds.includes(InvoiceTransaction.categoryId)
      ? creditCardsInvoices.getCache()
      .filter(r => 
        // Only paid invoices are account entries
        !!r.paymentDate && !!r.paymentAccountId &&
        // Paid
        (paid === undefined || (paid ? r.paid : !r.paid)) &&
        // Period
        (!period || period.contains(r.paymentDate || r.invoiceDate)) &&
        // Tags
        (tags.length === 0 || tags.every((tag) => r.tags?.includes(tag))) &&
        // Accounts
        (
          accountIds.length === 0
          ? (showArchived || !accounts.getLocalById(this.findAccountIdOfInvoice(r))?.archived)
          : (accountIds.length > 0 && accountIds.includes(this.findAccountIdOfInvoice(r)))
        )
      )
      .map<RegistryWithDetails>((invoice) => ({
        registry: new InvoiceTransaction(
          invoice, 
          (!light && creditCards.getLocalById(invoice.cardId)) || new CreditCard(invoice.cardId)
        ),
        category: !light ? categories.getLocalById(InvoiceTransaction.categoryId) : undefined,
        sourceName: accounts.getLocalById(invoice.paymentAccountId)?.name || 'Unknown Source',
      }))
      : [];

    const registries = ([...debit, ...credit])
      .sort((a, b) => sortableTime(b.registry.date) - sortableTime(a.registry.date));

    const filtered = search ? this.applySearch(registries, search) : registries;
    return limit && limit > 0 ? filtered.slice(0, limit) : filtered;
  }

  private applySearch(registries: RegistryWithDetails[], query: string): RegistryWithDetails[] {
    const trimmed = query.trim();
    if (!trimmed) return registries;

    return registries
      .map(r => ({
        item: r,
        score: searchScore(trimmed, {
          description: r.registry.description,
          name: r.sourceName,
          category: r.category?.name,
          value: r.registry.value,
        }),
      }))
      .filter(r => r.score > 0)
      .sort((a, b) => b.score - a.score)
      .map(r => r.item);
  }

  private findAccountIdOfInvoice({ paymentAccountId, cardId}: CreditCardInvoice): string {
    if (paymentAccountId) return paymentAccountId;

    return this.repositories.creditCards
      .getLocalById(cardId)?.accountId
      || ''
    ;
  }
}

/** Old records may have no valid date: they go to the end of the list. */
function sortableTime(date?: Date): number {
  const time = date?.getTime?.() ?? NaN;
  return Number.isNaN(time) ? Number.MIN_SAFE_INTEGER : time;
}

class TimelineFilterPeriodImpl {
  constructor(
    readonly start: Date,
    readonly end: Date
  ) {}

  public contains(date?: Date): boolean {
    if (!date) return false;
    return date >= this.start && date <= this.end;
  }

  static fromData(data: TimelineFilterPeriod) {
    return new TimelineFilterPeriodImpl(data.start, data.end);
  }
}
