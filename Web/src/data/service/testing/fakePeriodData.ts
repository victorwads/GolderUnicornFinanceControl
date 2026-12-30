import type { DocumentModel } from '@models';
import FinancialMonthPeriod from '@utils/FinancialMonthPeriod';
import type { BalanceCache, DateRange, LoadResult, MonthUnits, PeriodRepository } from '../BalanceService';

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

  /** As when nothing of it was read on this device. */
  forget() {
    this.downloaded = [];
    this.memory.clear();
  }
  addUpdatedEventListenner = (_listener: () => void) => () => undefined;
  getCache = () => [...this.memory].filter((item) => this.items.includes(item) && !item._deletedAt);
  hold = (range: DateRange) => {
    this.held.add(range);
    return () => {
      this.held.delete(range);
      this.memory = new Set([...this.memory].filter((item) => [...this.held].some((other) => this.isIn(item, other))));
    };
  };
  /** Resolves when the server answers. */
  answer: Promise<unknown> = Promise.resolve();
  /** The server never answers. */
  isUnanswered = false;
  loadPeriod = async (
    range: DateRange, { localOnly = false }: { localOnly?: boolean } = {}
  ): Promise<LoadResult> => {
    await Promise.resolve();
    const isLocal = this.downloaded.some(({ start, end }) => start <= range.start && end >= range.end);
    if (isLocal) this.fill(range);
    if (localOnly || !this.online) return { complete: isLocal, confirmed: false };
    await this.answer;
    if (this.isUnanswered) return { complete: isLocal, confirmed: false };
    if (!isLocal) {
      this.serverReads.push(...this.items.filter((item) => this.isIn(item, range)));
      this.downloaded.push(range);
    }
    await new Promise((resolve) => setTimeout(resolve));
    this.fill(range);
    return { complete: true, confirmed: !isLocal || this.confirmsLocal };
  };
  walk = async (options: { signal?: AbortSignal }, visit: (items: Model[]) => void | false | Promise<void | false>): Promise<LoadResult> => {
    this.walks++;
    await this.answer;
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

/** The rules of the cache: a change erases the balances from its month on. */
export class FakeBalanceCache implements BalanceCache {
  balances: Record<string, Record<string, number>> = {};
  online = true;
  saves: Record<string, MonthUnits>[] = [];
  private revision = 0;
  private updated = new Set<() => void>();

  constructor(private period: FinancialMonthPeriod) {}

  open = async (accountIds: string[], { localOnly = false }: { localOnly?: boolean } = {}) => ({
    months: new Map(accountIds.map((id) => [id, { ...this.balances[id] }])),
    canSave: this.online && !localOnly,
  });
  save = async (balances: Map<string, MonthUnits>, revision: string) => {
    if (!this.online || revision !== this.getRevision()) return false;
    this.saves.push(Object.fromEntries(balances));
    for (const [id, months] of balances) this.balances[id] = { ...this.balances[id], ...months } as Record<string, number>;
    this.tell();
    return true;
  };
  getRevision = () => `${this.revision}`;
  addUpdatedEventListenner = (listener: () => void) => {
    this.updated.add(listener);
    return () => { this.updated.delete(listener); };
  };
  get listeners() { return this.updated.size; }

  /** What the repositories do when entries change, with the previous and the new version of each one. */
  change(versions: { accountId: string; date?: Date }[]) {
    this.revision++;
    for (const { accountId, date } of versions) {
      const month = date?.getTime() ? this.period.getMonthForDate(date).key : '0000-00';
      const kept = Object.entries(this.balances[accountId] ?? {}).filter(([key]) => key < month);
      this.balances[accountId] = Object.fromEntries(kept);
    }
    this.tell();
  }
  private tell() { this.updated.forEach((listener) => listener()); }
}
