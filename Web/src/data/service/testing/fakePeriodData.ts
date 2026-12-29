import type { DocumentModel } from '@models';
import FinancialMonthPeriod from '@utils/FinancialMonthPeriod';
import type { BalanceSnapshotStore, DateRange, LoadResult, MonthUnits, PeriodRepository, SavedBalances } from '../BalanceService';

type Change = { accountId: string; month: string };
type ChangeListener = (changes: Change[] | null) => void;

/** A collection with the contract of the repositories loaded by period, that counts what is read. */
export class FakePeriodRepository<Model extends DocumentModel> implements PeriodRepository<Model> {
  /** Documents sent by the server. */
  serverReads: Model[] = [];
  /** Documents that were in memory at some moment. */
  loaded = new Set<Model>();
  walks = 0;
  /** Whether the change counters tell that what is on the device is the same as on the server. */
  confirmsLocal = true;
  online = true;
  private downloaded: DateRange[] = [];
  private held = new Set<DateRange>();
  private memory = new Set<Model>();

  constructor(public items: Model[], private dateOf: (item: Model) => Date | undefined) {}

  addUpdatedEventListenner = (_listener: () => void) => () => undefined;
  getCache = () => [...this.memory].filter((item) => this.items.includes(item) && !item._deletedAt);
  hold = (range: DateRange) => {
    this.held.add(range);
    return () => {
      this.held.delete(range);
      this.memory = new Set([...this.memory].filter((item) => [...this.held].some((other) => this.isIn(item, other))));
    };
  };
  loadPeriod = async (range: DateRange, { fresh = false, onLocal }: { fresh?: boolean; onLocal?: () => void } = {}): Promise<LoadResult> => {
    await Promise.resolve();
    const isLocal = this.downloaded.some(({ start, end }) => start <= range.start && end >= range.end);
    if (isLocal) this.fill(range);
    onLocal?.();
    if (!this.online) return { complete: isLocal, confirmed: false };
    if (!isLocal || fresh) {
      this.serverReads.push(...this.items.filter((item) => this.isIn(item, range)));
      this.downloaded.push(range);
    }
    await new Promise((resolve) => setTimeout(resolve));
    this.fill(range);
    return { complete: true, confirmed: fresh || !isLocal || this.confirmsLocal };
  };
  walk = async (options: { signal?: AbortSignal }, visit: (items: Model[]) => void | false | Promise<void | false>): Promise<LoadResult> => {
    this.walks++;
    const all = { start: new Date(-8.64e15), end: new Date(8.64e15) };
    const isLocal = this.downloaded.some(({ start, end }) => +start === +all.start && +end === +all.end);
    if (!this.online && !isLocal) return { complete: false, confirmed: false };
    if (!isLocal) {
      this.serverReads.push(...this.items);
      this.downloaded.push(all);
    }
    const time = (item: Model) => this.dateOf(item)?.getTime() ?? -Infinity;
    const items = this.items.filter((item) => !item._deletedAt).sort((a, b) => time(b) - time(a));
    for (let start = 0; start < items.length; start += 5) {
      await Promise.resolve();
      if (options.signal?.aborted || await visit(items.slice(start, start + 5)) === false) return { complete: false, confirmed: false };
    }
    return { complete: true, confirmed: this.online };
  };
  walkLocal = this.walk;

  private isIn(item: Model, { start, end }: DateRange) {
    const date = this.dateOf(item);
    return !!date && date >= start && date <= end;
  }
  private fill(range: DateRange) {
    this.items.filter((item) => this.isIn(item, range)).forEach((item) => {
      this.memory.add(item);
      this.loaded.add(item);
    });
  }
}

/** The rules of the saved balances: one counter per financial month, valid while its sum is the same. */
export class FakeSnapshotStore implements BalanceSnapshotStore {
  changes: Record<string, Record<string, number>> = {};
  balances: Record<string, Record<string, { units: number; counted: number }>> = {};
  online = true;
  denied = false;
  saves: { accountId: string; months: MonthUnits }[] = [];
  invalidated: string[] = [];
  private opened = new WeakMap<SavedBalances, Record<string, number>>();
  private updated = new Set<() => void>();
  private changed = new Set<ChangeListener>();

  constructor(private period: FinancialMonthPeriod) {}

  private count = (counters: Record<string, number> = {}, month: string) => Object.entries(counters)
    .reduce((sum, [key, value]) => (key <= month ? sum + value : sum), 0);

  open = async (accountIds: string[]) => {
    if (this.denied) throw new Error('permission-denied');
    return new Map(accountIds.map((accountId) => {
      const counters = { ...this.changes[accountId] };
      const config = this.getConfig();
      const valid = Object.entries(this.balances[accountId] ?? {})
        .filter(([month, { counted }]) => counted === this.count(counters, month))
        .map(([month, { units }]) => [month, units]);
      const result: SavedBalances = {
        accountId, months: Object.fromEntries(valid), canSave: this.online,
        getRevision: (month) => this.toRevision(counters, month, config),
      };
      this.opened.set(result, counters);
      return [accountId, result] as const;
    }));
  };
  save = async (balances: SavedBalances, months: MonthUnits) => {
    if (!this.online || this.denied) return false;
    const counters = this.opened.get(balances)!;
    this.saves.push({ accountId: balances.accountId, months });
    for (const [month, units] of Object.entries(months)) {
      (this.balances[balances.accountId] ??= {})[month] = { units: units!, counted: this.count(counters, month) };
    }
    this.updated.forEach((listener) => listener());
    return true;
  };
  invalidate = async (accountId: string) => {
    this.invalidated.push(accountId);
    this.touch([{ accountId, month: '0000-00' }]);
  };
  getRevision = (accountId: string, month: string) => this.toRevision(this.changes[accountId], month);
  private getConfig = () => `${this.period.getCutOffDay?.()}${this.period.getDisplayType?.()}`;
  private toRevision = (counters: Record<string, number> | undefined, month: string, config = this.getConfig()) => (
    `${config}|${this.count(counters, month)}`
  );
  addUpdatedEventListenner = (listener: () => void) => {
    this.updated.add(listener);
    return () => { this.updated.delete(listener); };
  };
  addBalanceChangeListener = (listener: ChangeListener) => {
    this.changed.add(listener);
    return () => { this.changed.delete(listener); };
  };
  get listeners() { return this.updated.size + this.changed.size; }

  /** What the repositories do when entries change, with the previous and the new version of each one. */
  change(versions: { accountId: string; date?: Date }[]) {
    this.touch(versions.map(({ accountId, date }) => ({
      accountId, month: date?.getTime() ? this.period.getMonthForDate(date).key : '0000-00',
    })));
  }
  private touch(changes: Change[]) {
    changes.forEach(({ accountId, month }) => {
      const counters = this.changes[accountId] ??= {};
      counters[month] = (counters[month] ?? 0) + 1;
    });
    this.changed.forEach((listener) => listener(changes));
    this.updated.forEach((listener) => listener());
  }
}
