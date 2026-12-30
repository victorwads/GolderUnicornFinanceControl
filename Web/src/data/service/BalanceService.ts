import type { AccountsRegistry, CreditCardInvoice } from "@models";
import FinancialMonthPeriod, { Month, MonthKey } from "@utils/FinancialMonthPeriod";
import type AccountsRepository from "../repositories/AccountsRepository";

/** Amounts are added as integer thousandths, so floating point errors do not accumulate. */
const PRECISION = 1000;
const toUnits = (value: number) => Math.round(value * PRECISION);
/** Joins the notices of one change: the entry and the saved balances arrive separately. */
const SETTLE_MS = 50;
/** Until it asks again, with internet, for entries that could not be read. */
const RETRY_MS = 30_000;
/** The longest that setTimeout() accepts. */
const MAX_TIMER_MS = 2 ** 31 - 1;

export type DateRange = { start: Date; end: Date };
/** `complete`: nothing is missing on this device. `confirmed`: nor anything of the server, so a balance can be saved. */
export type LoadResult = { complete: boolean; confirmed: boolean };

/** A collection that is loaded by period. Its memory cache has at least the periods held. */
export interface PeriodRepository<Model> {
  getCache(): Model[];
  /** Called after the memory cache changed. While there is a listener, changes of other devices arrive. */
  addUpdatedEventListenner(listener: () => void): () => void;
  hold(range: DateRange): () => void;
  /** `localOnly`: only what is on this device, without waiting for the server. */
  loadPeriod(range: DateRange, options?: { localOnly?: boolean }): Promise<LoadResult>;
  walk(options: { signal?: AbortSignal; everything?: boolean }, visit: (items: Model[]) => void | false): Promise<LoadResult>;
}

/** Accumulated at the end of each financial month, in thousandths and without the initial balance. */
export type MonthUnits = Partial<Record<MonthKey, number>>;

/**
 * Cache of the balances, by account and financial month, up to the current one. A change in an entry
 * discards the ones from its month on, in the same write; nothing is recalculated until a screen asks.
 */
export interface BalanceCache {
  /** `canSave` false when they may be old. `localOnly`: what is on this device, without waiting for the server. */
  open(accountIds: string[], options?: { localOnly?: boolean }): Promise<{ months: Map<string, MonthUnits>; canSave: boolean }>;
  /** Refused if an entry changed here since `revision`. */
  save(balances: Map<string, MonthUnits>, revision: string): Promise<boolean>;
  getRevision(): string;
  /** Called with any change, from this device or another. */
  addUpdatedEventListenner(listener: () => void): () => void;
}

export interface Balances {
  /** Empty when not complete: never a partial sum. */
  accounts: Map<string, number>;
  /** False when part of the entries is missing on this device, so the balances are not known. */
  complete: boolean;
}

type BalanceEffect = { accountId: string; date: Date; units: number };

function entryEffect({ accountId, date, value, paid }: AccountsRegistry): BalanceEffect | undefined {
  return paid && date?.getTime() ? { accountId, date, units: toUnits(value) } : undefined;
}

function invoiceEffect(invoice: CreditCardInvoice): BalanceEffect | undefined {
  const { paid, paymentAccountId, paymentDate, paidAmount } = invoice;
  // A date at 0 is an imported invoice without a payment date
  return paid && paymentAccountId && paymentDate?.getTime()
    ? { accountId: paymentAccountId, date: paymentDate, units: -toUnits(paidAmount) }
    : undefined;
}

/** Changes of each account in each financial month. */
class MonthTotals {
  private accounts = new Map<string, Map<MonthKey, number>>();

  constructor(private period: FinancialMonthPeriod) {}

  add(effect: BalanceEffect | undefined): void {
    if (!effect) return;
    const { key } = this.period.getMonthForDate(effect.date);
    const months = this.accounts.get(effect.accountId) ?? new Map<MonthKey, number>();
    this.accounts.set(effect.accountId, months.set(key, (months.get(key) ?? 0) + effect.units));
  }

  /** What each month from `first` to `last` ends with, starting from `units`. */
  accumulate(accountId: string, first: Month, last: Month, units: number): MonthUnits {
    const totals: MonthUnits = {};
    for (let month = first; month.key <= last.key; month = month.plusOneMonth()) {
      units += this.accounts.get(accountId)?.get(month.key) ?? 0;
      totals[month.key] = units;
    }
    return totals;
  }

  firstMonth(accountId: string): MonthKey | undefined {
    return [...this.accounts.get(accountId)?.keys() ?? []].sort()[0];
  }
}

/** `isKept`: saved, or being saved. It needs nothing else until the store tells a change. */
type Computed = Balances & { isKept: boolean };
const MISSING: Computed = { accounts: new Map(), complete: false, isKept: false };

/**
 * Balance of each account at the end of a financial month: the saved one, or the last saved before it plus
 * the entries after it, leaving every month in between saved. The whole history is only read when an account
 * has no saved month.
 */
export class BalanceService {
  /** Balances already saved, by account and month, to show at once when a screen is opened again. */
  private recent = new Map<string, number>();
  /** Which of the changes told by the store `recent` is of. */
  private version = 0;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private accounts: AccountsRepository,
    private entries: PeriodRepository<AccountsRegistry>,
    private invoices: PeriodRepository<CreditCardInvoice>,
    private store: BalanceCache,
    public readonly period: FinancialMonthPeriod,
    /** Gives `period` the financial month of the user, which may change at any moment. `localOnly`: the one of this device. */
    private syncPeriod: (localOnly?: boolean) => Promise<void> = async () => undefined
  ) {
    store.addUpdatedEventListenner(() => {
      this.version++;
      this.recent.clear();
    });
  }

  /** Balances at the end of the financial month that contains the date. */
  async load(accountIds: string[], date: Date = new Date(), now: Date = new Date()): Promise<Balances> {
    const ids = [...new Set(accountIds)];
    // One at a time: the second screen to ask uses what the first one read
    const result = this.queue.then(async () => {
      await this.syncPeriod();
      return this.getRecent(ids, date) ?? this.computeAndRemember(ids, date, now, false);
    });
    this.queue = result.catch(() => undefined);
    const { accounts, complete } = await result;
    return { accounts, complete };
  }

  private async computeAndRemember(accountIds: string[], date: Date, now: Date, localOnly: boolean): Promise<Computed> {
    const { version } = this;
    const keyOf = this.recentKeys(date);
    const balances = await this.compute(accountIds, date, now, localOnly);
    // Changed during the sum: it may be of before or after it
    if (balances.isKept && version === this.version) {
      balances.accounts.forEach((balance, id) => this.recent.set(keyOf(id), toUnits(balance) - this.getInitialUnits(id)));
    }
    return balances;
  }

  /** The end tells the month whatever the financial month of the person. */
  private recentKeys(date: Date): (accountId: string) => string {
    const { end } = this.period.getPeriodForDate(date);
    return (accountId) => `${accountId} ${+end}`;
  }

  /** The last ones, if nothing changed since. */
  private getRecent(accountIds: string[], date: Date): Balances | undefined {
    const keyOf = this.recentKeys(date);
    const accounts = new Map<string, number>();
    for (const accountId of accountIds) {
      const units = this.recent.get(keyOf(accountId));
      if (units === undefined) return undefined;
      accounts.set(accountId, this.toBalance(accountId, units));
    }
    return { accounts, complete: true };
  }

  /**
   * Loads and keeps up to date. The callback is only called when the result changes. A balance saved on
   * this device is the answer: the server is only asked, and the entries only read, when there is none.
   */
  watch(accountIds: () => string[], date: Date | undefined, onChange: (balances: Balances) => void): () => void {
    let active = true;
    let request = 0;
    let shown = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    let monthEnd: ReturnType<typeof setTimeout> | undefined;

    const show = (balances: Balances) => {
      const text = JSON.stringify([balances.complete, ...balances.accounts]);
      if (text === shown) return;
      shown = text;
      onChange(balances);
    };
    const reload = async () => {
      const current = ++request;
      const isCurrent = () => active && current === request;
      const day = date ?? new Date();
      clearTimeout(monthEnd);
      if (!date) monthEnd = setTimeout(schedule, Math.min(+this.period.getPeriodForDate(day).end - Date.now() + 1, MAX_TIMER_MS));
      const ids = [...new Set(accountIds())];
      try {
        const recent = this.getRecent(ids, day);
        if (recent && ids.length > 0) return show(recent);
        await this.syncPeriod(true);
        const local = ids.length > 0 ? await this.computeAndRemember(ids, day, new Date(), true) : MISSING;
        if (!isCurrent()) return;
        // A sum of this device may not have what others changed: it never replaces what is on the screen
        if (local.isKept || (local.complete && !shown)) show(local);
        if (local.isKept) {
          if (!date) this.downloadMonth(day);
          return;
        }

        const balances = await this.load(ids, day);
        if (!isCurrent()) return;
        show(balances);
        if (!balances.complete && navigator.onLine !== false) timer = setTimeout(reload, RETRY_MS);
      } catch (error) {
        console.error("Could not load the balances", error);
        if (isCurrent()) show(MISSING);
      }
    };
    const schedule = () => {
      // What was asked before this change must not be shown after it
      request++;
      clearTimeout(timer);
      timer = setTimeout(reload, SETTLE_MS);
    };
    const disposers = [
      this.accounts.addUpdatedEventListenner(schedule),
      this.store.addUpdatedEventListenner(schedule),
    ];
    window.addEventListener("online", schedule);
    reload();

    return () => {
      active = false;
      clearTimeout(timer);
      clearTimeout(monthEnd);
      window.removeEventListener("online", schedule);
      disposers.forEach((dispose) => dispose());
    };
  }

  /** Behind the screen: with its entries here, a change made offline can be summed. */
  private downloadMonth(date: Date): void {
    if (navigator.onLine === false) return;
    const range = this.period.getPeriodForDate(date);
    const release = this.hold(range);
    Promise.all([this.entries.loadPeriod(range), this.invoices.loadPeriod(range)])
      .catch((error) => console.warn("Could not download the current month", error))
      .finally(release);
  }

  /** Total shown without an account filter: entries of archived accounts are out, as in the timeline. */
  sumTimeline(balances: Map<string, number>): number {
    const values = this.accounts.getCache(true).map(({ id, archived, initialBalance = 0, _deletedAt }) => (
      archived ? (_deletedAt ? 0 : initialBalance) : (balances.get(id) ?? 0) - (_deletedAt ? initialBalance : 0)
    ));
    return sumBalances(values);
  }

  /** @param localOnly what is on this device. Not complete when a balance would need the whole history. */
  private async compute(accountIds: string[], date: Date, now: Date, localOnly: boolean): Promise<Computed> {
    const month = this.period.getMonthForDate(date);
    const current = this.period.getMonthForDate(now);
    const revision = this.store.getRevision();
    const { months: saved, canSave } = await this.store.open(accountIds, { localOnly });
    const openings = accountIds.map((id) => ({ id, ...findLatest(saved.get(id) ?? {}, month.key) }));
    if (openings.some(({ units }) => units === undefined)) {
      return localOnly ? MISSING : this.computeFromHistory(accountIds, month, current);
    }

    const first = openings.map((opening) => opening.month!).sort()[0];
    const start = first ? Month.fromKey(first).plusOneMonth() : month;
    if (start.key > month.key) {
      return { accounts: new Map(openings.map(({ id, units }) => [id, this.toBalance(id, units!)])), complete: true, isKept: true };
    }

    const range = { start: this.period.getMonthPeriod(start).start, end: this.period.getMonthPeriod(month).end };
    const release = this.hold(range);
    try {
      const { complete, confirmed } = join(await Promise.all([
        this.entries.loadPeriod(range, { localOnly }),
        this.invoices.loadPeriod(range, { localOnly }),
      ]));
      if (!complete) return MISSING;
      const totals = new MonthTotals(this.period);
      this.entries.getCache().forEach((entry) => totals.add(entryEffect(entry)));
      this.invoices.getCache().forEach((invoice) => totals.add(invoiceEffect(invoice)));

      const accounts = new Map<string, number>();
      const updates = new Map<string, MonthUnits>();
      for (const { id, month: from, units } of openings) {
        const months = totals.accumulate(id, Month.fromKey(from!).plusOneMonth(), month, units!);
        accounts.set(id, this.toBalance(id, months[month.key] ?? units!));
        updates.set(id, months);
      }
      const isKept = confirmed && canSave;
      if (isKept) this.save(updates, current, revision);
      return { accounts, complete, isKept };
    } finally {
      release();
    }
  }

  /** Reads everything once, and leaves every month of every account ready, up to the current one. */
  private async computeFromHistory(accountIds: string[], month: Month, current: Month): Promise<Computed> {
    const allIds = [...new Set([...accountIds, ...this.accounts.getCache(true).map(({ id }) => id)])];
    const revision = this.store.getRevision();
    const { canSave } = await this.store.open(allIds);
    const totals = new MonthTotals(this.period);
    const { complete, confirmed } = join(await Promise.all([
      this.entries.walk({ everything: true }, (items) => items.forEach((entry) => totals.add(entryEffect(entry)))),
      this.invoices.walk({ everything: true }, (items) => items.forEach((invoice) => totals.add(invoiceEffect(invoice)))),
    ]));
    if (!complete) return MISSING;

    const last = month.key > current.key ? month : current;
    const updates = new Map(allIds.map((id) => {
      // The month before the first entry too, always zero: earlier dates start from it
      const first = Month.fromKey(totals.firstMonth(id) ?? current.key).minusOneMonth();
      return [id, totals.accumulate(id, first.key < month.key ? first : month, last, 0)];
    }));
    const isKept = confirmed && canSave;
    if (isKept) this.save(updates, current, revision);
    return { accounts: new Map(accountIds.map((id) => [id, this.toBalance(id, updates.get(id)![month.key]!)])), complete, isKept };
  }

  /** Nobody waits for it: it only makes the next opening faster. Of the months that did not start yet nothing is saved. */
  private save(balances: Map<string, MonthUnits>, current: Month, revision: string): void {
    const started = [...balances].map(([id, months]): [string, MonthUnits] => (
      [id, Object.fromEntries(Object.entries(months).filter(([key]) => key <= current.key))]
    )).filter(([, months]) => Object.keys(months).length > 0);
    if (started.length === 0) return;
    this.store.save(new Map(started), revision).catch((error) => console.warn("Could not save the balances", error));
  }

  private hold(range: DateRange): () => void {
    const releases = [this.entries.hold(range), this.invoices.hold(range)];
    return () => releases.forEach((release) => release());
  }

  private getInitialUnits = (accountId: string) => toUnits(this.accounts.getLocalById(accountId)?.initialBalance || 0);

  private toBalance(accountId: string, units: number): number {
    return (units + this.getInitialUnits(accountId)) / PRECISION;
  }
}

function join(results: LoadResult[]): LoadResult {
  return {
    complete: results.every(({ complete }) => complete),
    confirmed: results.every(({ confirmed }) => confirmed),
  };
}

function findLatest(months: MonthUnits, until: MonthKey): { month: MonthKey; units: number } | undefined {
  const month = (Object.keys(months) as MonthKey[])
    .filter((key) => key <= until && Number.isSafeInteger(months[key]))
    .sort()
    .pop();
  return month && { month, units: months[month]! };
}

export type BalanceStatus = "loading" | "current" | "unavailable";

export const getBalanceStatus = ({ complete }: Balances): BalanceStatus => (complete ? "current" : "unavailable");

/** Adds balances without floating point errors. */
export function sumBalances(values: Iterable<number>): number {
  return [...values].reduce((sum, value) => sum + toUnits(value), 0) / PRECISION;
}
