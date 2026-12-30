import { AccountsRegistry, CreditCard, CreditCardInvoice, InvoiceTransaction, RegistryWithDetails } from "@models";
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

  /** Keeps a period in memory until the returned function is called. */
  public holdPeriod(period: TimelineFilterPeriod): () => void {
    const releases = this.sources.map((source) => source.hold(period));
    return () => releases.forEach((release) => release());
  }

  /**
   * Makes the items of a period available to getAccountItems().
   * @returns false when part of them is not on this device and could not be read.
   */
  public async loadPeriod(period: TimelineFilterPeriod, onLocal?: () => void): Promise<boolean> {
    let waiting = this.sources.length;
    const onSourceLocal = () => { if (--waiting === 0) onLocal?.(); };
    const results = await Promise.all(this.sources.map((source) => source.loadPeriod(period, { onLocal: onSourceLocal })));
    return results.every(({ complete }) => complete);
  }

  /**
   * Items of any date, without keeping the history in memory: only what matches the filters.
   * @param options.localOnly does not download what is missing on this device.
   * @returns the items, and whether nothing was left out.
   */
  public async findAccountItems(
    filters: TimelineFilterParams,
    { signal, localOnly = false, onProgress, onVisit }: {
      signal?: AbortSignal;
      localOnly?: boolean;
      onProgress?: (items: RegistryWithDetails[]) => void;
      /** Called with the oldest date read so far. */
      onVisit?: (date: Date) => void;
    } = {}
  ): Promise<{ items: RegistryWithDetails[]; complete: boolean }> {
    const { period: range, limit } = filters;
    const { accountTransactions, creditCardsInvoices } = this.repositories;
    const found: RegistryWithDetails[] = [];
    const getItems = () => this.arrange(found, filters);

    // The newest come first, so each collection stops when it has enough
    const visitor = <Model>(select: (items: Model[]) => RegistryWithDetails[]) => {
      const visit = { count: 0, enough: false };
      return {
        visit,
        onItems: (items: Model[]) => {
          const selected = select(items);
          found.push(...selected);
          visit.count += selected.length;
          if (selected.length > 0 && !signal?.aborted) onProgress?.(getItems());
          visit.enough = !!limit && visit.count >= limit;
          if (visit.enough) return false;
        },
      };
    };
    const entries = visitor<AccountsRegistry>((items) => {
      const oldest = items[items.length - 1]?.date;
      if (oldest) onVisit?.(oldest);
      return this.applySearch(this.selectEntries(items, filters), filters.search);
    });
    const invoices = visitor<CreditCardInvoice>((items) => this.applySearch(this.selectInvoices(items, filters), filters.search));

    const method = localOnly ? "walkLocal" : "walk";
    const [entriesResult, invoicesResult] = await Promise.all([
      accountTransactions[method]({ range, signal }, entries.onItems),
      creditCardsInvoices[method]({ range, signal }, invoices.onItems),
    ]);
    return {
      items: getItems(),
      complete: (entriesResult.complete || entries.visit.enough) && (invoicesResult.complete || invoices.visit.enough),
    };
  }

  /** Items of the entries in memory: see loadPeriod(). */
  public getAccountItems(filters: TimelineFilterParams = {}): RegistryWithDetails[] {
    const { accountTransactions, creditCardsInvoices } = this.repositories;
    const items = [
      ...this.selectEntries(accountTransactions.getCache(), filters),
      ...this.selectInvoices(creditCardsInvoices.getCache(), filters),
    ];
    return this.arrange(this.applySearch(items, filters.search), filters);
  }

  private get sources() {
    const { accountTransactions, creditCardsInvoices } = this.repositories;
    return [accountTransactions, creditCardsInvoices];
  }

  private selectEntries(entries: AccountsRegistry[], {
    period: periodData,
    categoryIds = [],
    tags = [],
    accountIds = [],
    showArchived = false,
    light = false,
    paid
  }: TimelineFilterParams): RegistryWithDetails[] {
    const { accounts, categories } = this.repositories;
    const period = periodData && TimelineFilterPeriodImpl.fromData(periodData);

    return entries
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

  }

  private selectInvoices(invoices: CreditCardInvoice[], {
    period: periodData,
    categoryIds = [],
    tags = [],
    accountIds = [],
    showArchived = false,
    light = false,
    paid
  }: TimelineFilterParams): RegistryWithDetails[] {
    const { accounts, categories, creditCards } = this.repositories;
    const period = periodData && TimelineFilterPeriodImpl.fromData(periodData);

    return categoryIds.length === 0 || categoryIds.includes(InvoiceTransaction.categoryId)
      ? invoices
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
  }

  /** By date, or by relevance when searching. */
  private arrange(items: RegistryWithDetails[], { limit, search }: TimelineFilterParams): RegistryWithDetails[] {
    const sorted = [...items].sort((a, b) => sortableTime(b.registry.date) - sortableTime(a.registry.date));
    const arranged = this.applySearch(sorted, search);
    return limit && limit > 0 ? arranged.slice(0, limit) : arranged;
  }

  private applySearch(registries: RegistryWithDetails[], query: string = ""): RegistryWithDetails[] {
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
