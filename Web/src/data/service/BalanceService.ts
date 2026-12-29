import type { AccountsRegistry, CreditCardInvoice } from "@models";
import FinancialMonthPeriod, { Month, MonthKey } from "@utils/FinancialMonthPeriod";
import type AccountsRepository from "../repositories/AccountsRepository";

/** Amounts are added as integer thousandths, so floating point errors do not accumulate. */
const PRECISION = 1000;
const toUnits = (value: number) => Math.round(value * PRECISION);
/** Joins the notices of one change: the entry and the saved balances arrive separately. */
const SETTLE_MS = 50;
/** Between attempts while the internet is on and part of the entries could not be read. */
const RETRY_MS = 15_000;
const MAX_RETRY_MS = 5 * 60_000;

export type DateRange = { start: Date; end: Date };
/** `confirmed`: the same as on the server, by its change counters or read from it now: a balance can be saved. */
export type LoadResult = { complete: boolean; confirmed: boolean };

/** A collection that is loaded by period. Its memory cache has at least the periods held. */
export interface PeriodRepository<Model> {
  getCache(): Model[];
  /** Called after the memory cache changed. While there is a listener, changes of other devices arrive. */
  addUpdatedEventListenner(listener: () => void): () => void;
  hold(range: DateRange): () => void;
  loadPeriod(range: DateRange, options?: { onLocal?: () => void; fresh?: boolean }): Promise<LoadResult>;
  walk(options: { signal?: AbortSignal; everything?: boolean }, visit: (items: Model[]) => void | false): Promise<LoadResult>;
}

/** Accumulated at the end of each financial month, in thousandths and without the initial balance. */
export type MonthUnits = Partial<Record<MonthKey, number>>;
export interface SavedBalances {
  accountId: string;
  months: MonthUnits;
  canSave: boolean;
  /** The one of the store when these balances were checked. Later changes do not alter it. */
  getRevision(month: MonthKey): string;
}

/**
 * Balances of closed months kept in the database, by account and financial month. A change in an entry
 * discards the ones from its month on, in the same write; nothing is recalculated until a screen asks.
 */
export interface BalanceSnapshotStore {
  open(accountIds: string[]): Promise<Map<string, SavedBalances>>;
  /** `balances` must be the object returned by `open`: it is refused if an entry changed since. */
  save(balances: SavedBalances, months: MonthUnits): Promise<boolean>;
  invalidate(accountId: string): Promise<void>;
  /** Changes with any change up to the month, from this device or another. Works offline and without access. */
  getRevision(accountId: string, month: MonthKey): string;
  addUpdatedEventListenner(listener: () => void): () => void;
  /** Null when the affected accounts or months are not known. */
  addBalanceChangeListener(listener: (changes: { accountId: string; month: string }[] | null) => void): () => void;
}

export interface Balances {
  /** When not complete, the last balances known for all the accounts asked, or empty: never a partial sum. */
  accounts: Map<string, number>;
  /** False when part of the entries is missing on this device, so the current balances are not known. */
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

  get(accountId: string, month: MonthKey): number {
    return this.accounts.get(accountId)?.get(month) ?? 0;
  }

  firstMonth(accountId: string): MonthKey | undefined {
    return [...this.accounts.get(accountId)?.keys() ?? []].sort()[0];
  }
}

/**
 * Balance of each account at the end of a financial month: the last saved month plus the
 * entries after it. The whole history is only read when an account has no saved month.
 */
/** `confirmed`: the server had the same entries. Not so when offline or not allowed to save. */
interface SessionBalance {
  units: number;
  revision: string;
  confirmed: boolean;
}

export class BalanceService {
  /** Closed months computed here, for when they could not be saved: offline or not allowed. */
  private session = new Map<string, Partial<Record<MonthKey, SessionBalance>>>();
  /** Last balances of each account and month, to show at once when a screen is opened again. */
  private recent = new Map<string, { units: number; revision: string }>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private accounts: AccountsRepository,
    private entries: PeriodRepository<AccountsRegistry>,
    private invoices: PeriodRepository<CreditCardInvoice>,
    private store: BalanceSnapshotStore,
    public readonly period: FinancialMonthPeriod,
    /** Gives `period` the financial month of the user, which may change at any moment. */
    private syncPeriod: () => Promise<void> = async () => undefined
  ) {}

  /** Balances at the end of the financial month that contains the date. */
  load(accountIds: string[], date: Date = new Date(), now: Date = new Date()): Promise<Balances> {
    // One at a time: the second screen to ask uses what the first one saved
    const result = this.queue.then(() => this.computeAndRemember([...new Set(accountIds)], date, now));
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async computeAndRemember(accountIds: string[], date: Date, now: Date): Promise<Balances> {
    await this.syncPeriod();
    const { key } = this.period.getMonthForDate(date);
    const revisions = this.getRevisions(accountIds, key);
    const balances = await this.compute(accountIds, date, now);
    if (!balances.complete) return this.getLastKnown(accountIds, key);
    for (const [accountId, balance] of balances.accounts) {
      // Changed during the sum: it may be of before or after it
      const revision = this.store.getRevision(accountId, key);
      if (revisions.get(accountId) !== revision) continue;
      this.recent.set(`${accountId} ${key}`, { units: toUnits(balance) - this.getInitialUnits(accountId), revision });
    }
    return balances;
  }

  /** From before the changes that this device cannot sum, to be shown as outdated. */
  private getLastKnown(accountIds: string[], month: MonthKey): Balances {
    const accounts = new Map<string, number>();
    for (const accountId of accountIds) {
      const recent = this.recent.get(`${accountId} ${month}`);
      if (!recent) return { accounts: new Map(), complete: false };
      accounts.set(accountId, this.toBalance(accountId, recent.units));
    }
    return { accounts, complete: false };
  }

  private findRecent(accountIds: string[], date: Date = new Date()): Balances | undefined {
    const { key } = this.period.getMonthForDate(date);
    const accounts = new Map<string, number>();
    for (const accountId of accountIds) {
      const recent = this.recent.get(`${accountId} ${key}`);
      if (!recent || recent.revision !== this.store.getRevision(accountId, key)) return undefined;
      accounts.set(accountId, this.toBalance(accountId, recent.units));
    }
    return { accounts, complete: true };
  }

  /**
   * Loads and keeps up to date. The callback is only called when the result changes: at once with the last
   * known balances, if nothing changed since, and again only if checking them gives something else.
   */
  watch(accountIds: () => string[], date: Date | undefined, onChange: (balances: Balances) => void): () => void {
    let active = true;
    let request = 0;
    let shown = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let retryMs = RETRY_MS;

    const show = (balances: Balances) => {
      // The server may take a while to answer after the internet is back
      clearTimeout(retry);
      if (balances.complete) retryMs = RETRY_MS;
      else if (navigator.onLine !== false) {
        retry = setTimeout(reload, retryMs);
        // A server that keeps refusing must not be asked all day by a forgotten tab
        retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
      }
      const text = JSON.stringify([balances.complete, ...balances.accounts]);
      if (text === shown) return;
      shown = text;
      onChange(balances);
    };
    const reload = async () => {
      const current = ++request;
      clearTimeout(retry);
      try {
        const balances = await this.load(accountIds(), date);
        if (active && current === request) show(balances);
      } catch (error) {
        console.error("Could not load the balances", error);
        if (active && current === request) show(this.getLastKnown(accountIds(), this.period.getMonthForDate(date ?? new Date()).key));
      }
    };
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(reload, SETTLE_MS);
    };
    const disposers = [
      this.accounts.addUpdatedEventListenner(schedule),
      this.entries.addUpdatedEventListenner(schedule),
      this.invoices.addUpdatedEventListenner(schedule),
      this.store.addUpdatedEventListenner(schedule),
      this.store.addBalanceChangeListener(schedule),
    ];
    const reconnect = () => {
      retryMs = RETRY_MS;
      schedule();
    };
    window.addEventListener("online", reconnect);
    const recent = this.findRecent(accountIds(), date);
    if (recent) show(recent);
    reload();

    return () => {
      active = false;
      clearTimeout(timer);
      clearTimeout(retry);
      window.removeEventListener("online", reconnect);
      disposers.forEach((dispose) => dispose());
    };
  }

  /** Total shown without an account filter: entries of archived accounts are out, as in the timeline. */
  sumTimeline(balances: Map<string, number>): number {
    const values = this.accounts.getCache(true).map(({ id, archived, initialBalance = 0, _deletedAt }) => (
      archived ? (_deletedAt ? 0 : initialBalance) : (balances.get(id) ?? 0) - (_deletedAt ? initialBalance : 0)
    ));
    return sumBalances(values);
  }

  private async compute(accountIds: string[], date: Date, now: Date): Promise<Balances> {
    const month = this.period.getMonthForDate(date);
    const lastClosed = this.period.getMonthForDate(now).minusOneMonth();
    const { saved, revisions } = await this.open(accountIds, lastClosed.key);
    const openings = new Map(accountIds.map((id) => [id, this.findOpening(id, saved, month.key)]));

    if ([...openings.values()].some((opening) => !opening)) {
      return this.computeFromHistory(accountIds, month, lastClosed);
    }

    const first = [...openings.values()].map((opening) => opening!.month).sort()[0];
    const start = first ? Month.fromKey(first).plusOneMonth() : month;
    const lastToSave = month.key < lastClosed.key ? month : lastClosed;
    const canSave = [...saved.values()].some((item) => item.canSave);

    const release = this.hold({ start: this.startOf(start), end: this.endOf(month) });
    try {
      let closed = await this.loadMonths(start, lastToSave, false);
      if (canSave && closed.complete && !closed.confirmed) closed = await this.confirmMonths(start, lastToSave);
      const open = await this.loadMonths(lastToSave.key < start.key ? start : lastToSave.plusOneMonth(), month, false);
      const totals = new MonthTotals(this.period);
      this.entries.getCache().forEach((entry) => totals.add(entryEffect(entry)));
      this.invoices.getCache().forEach((invoice) => totals.add(invoiceEffect(invoice)));

      const result = new Map<string, number>();
      const updates: [string, MonthUnits][] = [];
      for (const [accountId, opening] of openings) {
        const months: MonthUnits = {};
        let units = opening!.units;
        for (let current = Month.fromKey(opening!.month).plusOneMonth(); current.key <= month.key; current = current.plusOneMonth()) {
          units += totals.get(accountId, current.key);
          if (current.key <= lastToSave.key) months[current.key] = units;
        }
        result.set(accountId, this.toBalance(accountId, units));
        updates.push([accountId, months]);
      }
      this.keep(updates, saved, closed, revisions, lastClosed.key);
      return { accounts: result, complete: closed.complete && open.complete };
    } finally {
      release();
    }
  }

  /** Reads everything once, and leaves every closed month of every account ready. */
  private async computeFromHistory(accountIds: string[], month: Month, lastClosed: Month): Promise<Balances> {
    const allIds = [...new Set([...accountIds, ...this.accounts.getCache(true).map(({ id }) => id)])];
    const { saved, revisions } = await this.open(allIds, lastClosed.key);
    const totals = new MonthTotals(this.period);
    const loaded = join(await Promise.all([
      this.entries.walk({ everything: true }, (items) => items.forEach((entry) => totals.add(entryEffect(entry)))),
      this.invoices.walk({ everything: true }, (items) => items.forEach((invoice) => totals.add(invoiceEffect(invoice)))),
    ]));

    const result = new Map<string, number>();
    const updates: [string, MonthUnits][] = [];
    const last = month.key > lastClosed.key ? month : lastClosed;
    for (const accountId of allIds) {
      const months: MonthUnits = {};
      const first = totals.firstMonth(accountId) ?? lastClosed.key;
      // The month before the first entry too, always zero: earlier dates start from it
      const start = [Month.fromKey(first).minusOneMonth().key, month.key, lastClosed.key].sort()[0];
      let units = 0;
      let balance = 0;
      for (let current = Month.fromKey(start); current.key <= last.key; current = current.plusOneMonth()) {
        units += totals.get(accountId, current.key);
        if (current.key <= lastClosed.key) months[current.key] = units;
        if (current.key === month.key) balance = units;
      }
      if (accountIds.includes(accountId)) result.set(accountId, this.toBalance(accountId, balance));

      const before = saved.get(accountId)?.months ?? {};
      const differs = (Object.keys(before) as MonthKey[]).some((key) => before[key] !== (months[key] ?? 0));
      if (differs && loaded.confirmed && revisions.get(accountId) === this.store.getRevision(accountId, lastClosed.key)) {
        // Something changed the entries without discarding the balances, such as an old version of the app
        console.warn("Saved balances differed from the entries and were discarded");
        saved.delete(accountId);
        this.store.invalidate(accountId).catch((error) => console.warn("Could not discard the saved balances", error));
      }
      updates.push([accountId, months]);
    }
    this.keep(updates, saved, loaded, revisions, lastClosed.key);
    return { accounts: result, complete: loaded.complete };
  }

  /** The balances do not wait for the writes: they only make the next opening faster. */
  private keep(
    updates: [string, MonthUnits][], saved: Map<string, SavedBalances>, loaded: LoadResult, revisions: Map<string, string>, lastClosed: MonthKey
  ): void {
    if (!loaded.complete) return;
    for (const [accountId, months] of updates) {
      // The same at the last month means that no month before it changed during the sum
      if (revisions.get(accountId) !== this.store.getRevision(accountId, lastClosed)) continue;
      // A counter may have arrived before its entry. Offline or without access there is nothing newer to wait for
      if (saved.get(accountId)?.canSave && !loaded.confirmed) continue;
      const kept = this.session.get(accountId) ?? {};
      this.session.set(accountId, kept);
      for (const [key, units] of Object.entries(months) as [MonthKey, number][]) {
        kept[key] = { units, revision: this.store.getRevision(accountId, key), confirmed: !!saved.get(accountId)?.canSave };
      }

      const balances = saved.get(accountId);
      if (!balances?.canSave) continue;
      const missing = Object.fromEntries(Object.entries(months).filter(([key]) => !(key in balances.months)));
      if (Object.keys(missing).length === 0) continue;
      this.store.save(balances, missing).catch((error) => console.warn("Could not save the balances", error));
    }
  }

  private getRevisions(accountIds: string[], month: MonthKey): Map<string, string> {
    return new Map(accountIds.map((id) => [id, this.store.getRevision(id, month)]));
  }

  /**
   * `revisions` are of the same instant as the balances: what changes after it refuses the save and
   * is not kept here. Read later they would hide a change that the balances do not have; read before,
   * the first opening, which waits for the counters, would never save.
   */
  private async open(accountIds: string[], lastClosed: MonthKey) {
    // Only for when the balances cannot be read, and everything is summed after this
    const before = this.getRevisions(accountIds, lastClosed);
    let saved = new Map<string, SavedBalances>();
    try {
      saved = await this.store.open(accountIds);
    } catch (error) {
      console.warn("Could not read the saved balances", error);
    }
    const revisions = new Map(accountIds.map((id) => [id, saved.get(id)?.getRevision(lastClosed) ?? before.get(id)!]));
    return { saved, revisions };
  }

  private findOpening(accountId: string, saved: Map<string, SavedBalances>, until: MonthKey) {
    const months: MonthUnits = {};
    const kept = this.session.get(accountId) ?? {};
    for (const [key, { units, revision, confirmed }] of Object.entries(kept) as [MonthKey, SessionBalance][]) {
      // Summed offline: a counter may have arrived without its entry, so back online it is summed again
      if (!confirmed && saved.get(accountId)?.canSave) delete kept[key];
      else if (key <= until && revision === this.store.getRevision(accountId, key)) months[key] = units;
    }
    Object.assign(months, saved.get(accountId)?.months);
    const month = (Object.keys(months) as MonthKey[])
      .filter((key) => key <= until && Number.isSafeInteger(months[key]))
      .sort()
      .pop();
    return month && { month, units: months[month]! };
  }

  /** @param fresh asks the server again, even for what is already on this device. */
  private async loadMonths(first: Month, last: Month, fresh: boolean): Promise<LoadResult> {
    if (first.key > last.key) return { complete: true, confirmed: true };
    const range = { start: this.startOf(first), end: this.endOf(last) };
    return join(await Promise.all([
      this.entries.loadPeriod(range, { fresh }),
      this.invoices.loadPeriod(range, { fresh }),
    ]));
  }

  /** Only the months the server did not confirm yet are read again, which costs one read per entry. */
  private async confirmMonths(first: Month, last: Month): Promise<LoadResult> {
    const months: Month[] = [];
    for (let month = first; month.key <= last.key; month = month.plusOneMonth()) months.push(month);
    return join(await Promise.all(months.map(async (month) => {
      const result = await this.loadMonths(month, month, false);
      return result.confirmed ? result : this.loadMonths(month, month, true);
    })));
  }

  private hold(range: DateRange): () => void {
    const releases = range.start <= range.end ? [this.entries.hold(range), this.invoices.hold(range)] : [];
    return () => releases.forEach((release) => release());
  }

  private startOf = (month: Month) => this.period.getMonthPeriod(month).start;
  private endOf = (month: Month) => this.period.getMonthPeriod(month).end;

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

export type BalanceStatus = "loading" | "current" | "outdated" | "unavailable";

export function getBalanceStatus({ accounts, complete }: Balances): BalanceStatus {
  if (complete) return "current";
  return accounts.size > 0 ? "outdated" : "unavailable";
}

/** Adds balances without floating point errors. */
export function sumBalances(values: Iterable<number>): number {
  return [...values].reduce((sum, value) => sum + toUnits(value), 0) / PRECISION;
}
