import {
  and, DocumentData, getCountFromServer, getDocFromCache, getDocs, getDocsFromCache, doc,
  limit, or, orderBy, Query, query, QuerySnapshot, Timestamp, where,
} from "firebase/firestore";

import type { DocumentModel } from "@models";
import { ProjectStorage } from "@utils/ProjectStorage";
import type Encryptor from "../crypt/Encryptor";
import { addRange, ALL_TIME, contains, CoveredRange, DateRange, findMissing, FIRST_DATE, LAST_DATE } from "./coverage";
import { readLocalFinancialMonth } from "./financialMonth";
import { addResourceUse } from "./ResourcesUseRepositoryShared";
import RepositoryWithCrypt from "./RepositoryWithCrypt";
import { getCursorLimit } from "./syncState";

export type { DateRange } from "./coverage";

export interface LoadResult {
  /** Nothing of what was asked is missing on this device. */
  complete: boolean;
  /** The server confirmed it now, with nothing waiting to be sent: balances may be saved from it. */
  confirmed: boolean;
  /** What could not be read. */
  missing: DateRange[];
}

export interface WalkOptions {
  range?: DateRange;
  signal?: AbortSignal;
  /**
   * For who needs every entry: downloads all that is missing before the first visit, from the
   * oldest to the newest. Without it, a visitor that ends early avoids downloading the rest.
   */
  everything?: boolean;
}

/** Returning false ends the walk. */
export type WalkVisitor<Model> = (items: Model[]) => void | false | Promise<void | false>;

/**
 * What the server has already sent completely. The Firestore cache alone cannot tell a month
 * without entries from one never read. Changes made after a period was read arrive by
 * `_updatedAt`, whatever the period.
 */
interface Coverage {
  ranges: CoveredRange[];
  /** Entries without a usable date, which no period includes. */
  undated: boolean;
  /** Invoice months, as "AAAA-MM", read by their own fields. */
  invoices: string[];
  /** A document that must be in the cache: without it the browser dropped the data. */
  probe?: string;
}

const EMPTY: Coverage = { ranges: [], undated: false, invoices: [] };
const WALK_CHUNK = 500;

const isOffline = () => navigator.onLine === false;

/**
 * Collections too large to be kept in memory: they are read by period. The memory has only
 * the periods some screen holds, and what was asked by id or written here.
 *
 * While there are screens that need everything, waitUntilReady() and getAll() still read and
 * keep the whole collection.
 */
export default abstract class PeriodRepository<Model extends DocumentModel> extends RepositoryWithCrypt<Model> {
  /** Field with the date of the entry. */
  protected abstract readonly dateField: string;

  private keepsAll = false;
  private held = new Set<DateRange>();
  /** Being read now: parts of a screen ask for the same period at the same time. */
  private reading = new Map<string, Promise<unknown>>();
  private probed: Promise<void> | null = null;
  private starting: Promise<boolean> | null = null;
  private recentSync: Promise<boolean> | null = null;
  private hasSynced = false;
  /** Whether the last answer had any document. */
  private hasRecent = false;
  private queryEncryptor?: Encryptor;

  public override config(encryptor: Encryptor): void {
    super.config(encryptor);
    this.queryEncryptor = encryptor;
  }

  public override async reset(userId?: string): Promise<void> {
    await super.reset(userId);
    this.keepsAll = false;
    this.held.clear();
    this.reading.clear();
    this.probed = null;
    this.starting = null;
    this.recentSync = null;
    this.hasSynced = false;
  }

  protected getDate(model: Model): Date | undefined {
    const date = (model as unknown as Record<string, unknown>)[this.dateField];
    return date instanceof Date && !Number.isNaN(date.getTime()) ? date : undefined;
  }

  // ---- By period

  /**
   * Puts in getCache() the entries of a period: first what is on the device, then what was
   * never read from the server. Without a hold() on the period they may leave the memory.
   * @param options.onLocal called when the ones of the device are in memory.
   * @param options.localOnly does not use the server: `complete` tells whether the device had it all.
   */
  public async loadPeriod(
    range: DateRange, { onLocal, localOnly = false }: { onLocal?: () => void; localOnly?: boolean } = {}
  ): Promise<LoadResult> {
    await this.checkProbe();
    const key = `${range.start.getTime()} ${range.end.getTime()}`;
    await this.share(`local ${key}`, async () => {
      const at = ++this.clock;
      await this.keep(await this.readLocalRange(range), range, at);
    });
    onLocal?.();
    if (localOnly) {
      const missing = this.hasAll() ? [] : findMissing(this.readCoverage().ranges, range);
      return { complete: missing.length === 0, confirmed: false, missing };
    }

    return this.share(key, () => this.updatePeriod(range));
  }

  private async updatePeriod(range: DateRange): Promise<LoadResult> {
    const { result, changed } = await this.download(range);
    if (changed) {
      const at = ++this.clock;
      const docs = await this.readLocalRange(range);
      const present = new Set(docs.map(({ id }) => id));
      await this.keep(docs, range, at);
      for (const model of this.getCache(true)) {
        if (this.storedIds.has(model.id) && !present.has(model.id) && contains(range, this.getDate(model))) this.removeFromCache(model.id, at);
      }
    }
    return result;
  }

  /** The same answer for whoever asks before it arrives, unless something changed in between. */
  private share<T>(key: string, read: () => Promise<T>): Promise<T> {
    const current = this.reading.get(key) as Promise<T> | undefined;
    if (current) return current;
    const promise = read().finally(() => { if (this.reading.get(key) === promise) this.reading.delete(key); });
    this.reading.set(key, promise);
    return promise;
  }

  /** Whoever asks from now on needs what changed meanwhile. */
  protected forgetReading(): void {
    this.reading.clear();
    this.recentSync = null;
    this.leaveSync();
  }

  protected override forgetSync(): void {
    super.forgetSync();
    ProjectStorage.remove(this.coverageKey);
  }

  /** The periods are read again when they are asked. */
  protected override async syncAfterWipe() {
    if (this.keepsAll) return super.syncAfterWipe();
    await this.ensureCursor();
    return null;
  }

  protected override callEventListenners(): void {
    this.reading.clear();
    super.callEventListenners();
  }

  protected override track<T>(related: Set<string>, write: () => Promise<T>): Promise<T> {
    this.reading.clear();
    return super.track(related, write);
  }

  /** Keeps a period in memory until the returned function is called. */
  public hold(range: DateRange): () => void {
    const entry = { ...range };
    this.held.add(entry);
    return () => {
      if (!this.held.delete(entry) || this.keepsAll) return;
      for (const model of this.getCache(true)) {
        if (this.storedIds.has(model.id) && !this.shouldKeep(model)) this.evictFromCache(model.id);
      }
    };
  }

  /**
   * The entries of an invoice month, of every card: the card is encrypted and cannot be asked.
   * Use the returned items: no hold() covers them, since an open invoice has no payment date,
   * so they may leave the memory at any moment.
   */
  public loadInvoiceMonth(
    year: number, month: number, { localOnly = false }: { localOnly?: boolean } = {}
  ): Promise<LoadResult & { items: Model[] }> {
    return this.share(`invoice ${year}-${month} ${localOnly}`, () => this.readInvoiceMonth(year, month, localOnly));
  }

  private async readInvoiceMonth(year: number, month: number, localOnly: boolean): Promise<LoadResult & { items: Model[] }> {
    await this.checkProbe();
    const key = `${year}-${String(month).padStart(2, "0")}`;
    const source = this.createInvoiceMonthQuery(year, month);
    const read = async () => {
      const at = ++this.clock;
      const local = await getDocsFromCache(source);
      const models = await this.decode(local.docs);
      models.forEach((model) => this.applyToCache(model, at));
      const items = models.filter((model) => {
        const entry = model as { year?: number; month?: number };
        return !model._deletedAt && entry.year === year && entry.month === month;
      });
      return { local, items };
    };

    const isCovered = () => this.hasAll() || this.readCoverage().invoices.includes(key);
    if (localOnly || isOffline()) return { items: (await read()).items, complete: isCovered(), confirmed: false, missing: [] };

    const isRecent = await this.syncRecent();
    if (!isCovered()) {
      const snap = await this.fetch(source).catch(this.toNull);
      if (snap && !snap.metadata.fromCache) {
        const coverage = this.readCoverage();
        this.writeCoverage({ ...coverage, invoices: [...coverage.invoices, key], probe: coverage.probe ?? snap.docs[0]?.id });
      }
    }
    const { local, items } = await read();
    const complete = isCovered();
    return { items, complete, confirmed: complete && isRecent && !hasPending(local), missing: [] };
  }

  /**
   * An entry of any period: the one of this device, after what changed recently, so an edit does
   * not start from an old month or account. Only one that was never here is asked by id.
   * @throws when it is not on this device and there is no connection: it may exist.
   */
  public async loadById(id: string): Promise<Model | undefined> {
    if (!isOffline()) await this.syncRecent();
    const at = ++this.clock;
    let model = (await this.readStored(id))?.model;
    if (!model) {
      const found = isOffline() ? null : await this.readFromServer(id);
      if (found === null) throw new Error(`${this.entityName} ${id} is not on this device`);
      model = found;
    }
    if (model) this.applyToCache(model, at);
    else this.removeFromCache(id, at);
    return this.getStored(id);
  }

  // ---- All the history, in parts

  /**
   * Visits the entries from the newest to the oldest and the undated at the end, without
   * keeping them in memory. Downloads what is missing, one financial month at a time: only
   * for what the person asked or to create the first balances. If interrupted, the next one
   * does not download again what this one did.
   */
  public async walk({ range = ALL_TIME, signal, everything = false }: WalkOptions, visit: WalkVisitor<Model>): Promise<LoadResult> {
    if (isOffline()) return this.walkLocal({ range, signal }, visit);
    await this.checkProbe();
    const isRecent = await this.syncRecent();
    if (everything) await this.downloadHistory(range, signal);
    if (this.isCovered(range)) return this.walkCovered(range, isRecent, signal, visit);

    let confirmed = true;
    let oldest: { date?: Date } | null | undefined;
    let end = range.end;
    let start = maxDate(range.start, startOfMonth(minDate(new Date(), end)));
    while (true) {
      const chunk = { start, end };
      const { result } = await this.download(chunk, isRecent);
      confirmed &&= result.confirmed;
      if (!result.complete) return { complete: false, confirmed: false, missing: [{ start: range.start, end }] };

      const docs = await this.readLocalRange(chunk);
      const isDone = signal?.aborted || await this.visitDocs(docs, chunk, visit) === false;
      if (isDone) return { complete: false, confirmed: false, missing: findMissing(this.readCoverage().ranges, range) };
      if (start <= range.start) break;

      // Months without entries may be a gap or the beginning
      if (docs.length === 0) {
        oldest ??= await this.findOldest(range).then((date) => ({ date }), this.toNull);
        if (!oldest) return { complete: false, confirmed: false, missing: findMissing(this.readCoverage().ranges, range) };
        if (!oldest.date || oldest.date >= start) {
          this.cover({ start: range.start, end: start });
          break;
        }
      }
      end = new Date(start.getTime() - 1);
      start = maxDate(range.start, startOfMonth(end));
    }

    if (range.start > FIRST_DATE) return { complete: true, confirmed, missing: [] };
    const undated = await this.downloadUndated();
    if (undated === null) return { complete: false, confirmed: false, missing: [] };
    await this.visitDocs(undated, null, visit);
    return { complete: true, confirmed, missing: [] };
  }

  private isCovered(range: DateRange): boolean {
    const { ranges, undated } = this.readCoverage();
    return findMissing(ranges, range).length === 0 && (undated || range.start > FIRST_DATE);
  }

  /** One read of the device is much faster than one for each month. */
  private async walkCovered(range: DateRange, isRecent: boolean, signal: AbortSignal | undefined, visit: WalkVisitor<Model>): Promise<LoadResult> {
    const { isPending, ...result } = await this.walkStored({ range, signal }, visit);
    return { ...result, confirmed: result.complete && isRecent && !isPending };
  }

  /**
   * From the oldest month to the newest. To read a month, Firestore also goes through what the
   * device received after it, so the most used months have to be the last ones: with 10,000
   * entries, reading one takes 40 ms instead of 350.
   */
  private async downloadHistory(range: DateRange, signal?: AbortSignal): Promise<void> {
    if (this.isCovered(range)) return;
    const oldest = await this.findOldest(range).catch(this.toNull);
    if (oldest === null) return;

    const now = new Date();
    let start = maxDate(range.start, startOfMonth(minDate(oldest ?? now, now)));
    if (start > range.start) this.cover({ start: range.start, end: new Date(start.getTime() - 1) });
    while (start <= range.end && !signal?.aborted) {
      const isFuture = start > now;
      const end = isFuture ? range.end : minDate(range.end, endOfMonth(start));
      if (findMissing(this.readCoverage().ranges, { start, end }).length > 0) {
        const { result } = await this.download({ start, end }, true);
        if (!result.complete) return;
      }
      start = new Date(end.getTime() + 1);
    }
    if (!signal?.aborted && range.start <= FIRST_DATE) await this.downloadUndated();
  }

  /** Undefined without entries. Each form of storing a date has its own order. */
  private async findOldest(range: DateRange): Promise<Date | undefined> {
    const dates = await Promise.all(this.createRangeConditions(range).map(async (condition) => {
      const snap = await this.fetch(query(this.ref, condition, orderBy(this.dateField), limit(1)));
      if (snap.metadata.fromCache) throw new Error("The server did not answer");
      return snap.docs[0] && this.readDate(snap.docs[0].data());
    }));
    const found = dates.filter((date) => date !== undefined);
    return found.length > 0 ? new Date(Math.min(...found.map(Number))) : undefined;
  }

  /** As walk(), with only what is on the device. `missing` tells the periods never downloaded. */
  public async walkLocal(options: WalkOptions, visit: WalkVisitor<Model>): Promise<LoadResult> {
    const { isPending: _, ...result } = await this.walkStored(options, visit);
    return result;
  }

  private async walkStored(
    { range = ALL_TIME, signal }: WalkOptions, visit: WalkVisitor<Model>
  ): Promise<LoadResult & { isPending: boolean }> {
    await this.checkProbe();
    const isWhole = range.start <= FIRST_DATE;
    // The undated ones can only be found by reading everything
    const snap = await getDocsFromCache(isWhole ? this.ref : this.createRangeQuery(range));
    const { docs } = snap;
    addResourceUse({ db: { local: { queryReads: 1, docReads: docs.length } } });

    // Only the dates, to decrypt a part at a time in order
    const dated = await Promise.all(docs.map(async (document) => ({ document, date: await this.readDate(document.data()) })));
    const chosen = dated
      .filter(({ date }) => date ? contains(range, date) : isWhole)
      .sort((a, b) => (b.date?.getTime() ?? -Infinity) - (a.date?.getTime() ?? -Infinity) || 0)
      .map(({ document }) => document);

    const { ranges, undated } = this.readCoverage();
    const missing = this.hasAll() ? [] : findMissing(ranges, range);
    const isPending = hasPending(snap);
    const stopped = { complete: false, confirmed: false, missing, isPending };
    for (let start = 0; start < chosen.length; start += WALK_CHUNK) {
      if (signal?.aborted) return stopped;
      const models = (await this.decode(chosen.slice(start, start + WALK_CHUNK))).filter((model) => !model._deletedAt);
      if (models.length > 0 && await visit(models) === false) return stopped;
    }
    return { complete: missing.length === 0 && (!isWhole || undated || this.hasAll()), confirmed: false, missing, isPending };
  }

  /** What changed since a moment, on this device. Physical deletions leave no trace. */
  public async getChangesSince(date: Date): Promise<{ items: Model[]; deletedIds: string[] }> {
    if (!isOffline()) await this.syncRecent();
    const { docs } = await getDocsFromCache(await this.createUpdatedSinceQuery(Timestamp.fromDate(date)));
    addResourceUse({ db: { local: { queryReads: 1, docReads: docs.length } } });
    const models = await this.decode(docs);
    return {
      items: models.filter((model) => !model._deletedAt),
      deletedIds: models.filter((model) => model._deletedAt).map(({ id }) => id),
    };
  }

  // ---- The whole collection in memory, for the screens not migrated yet

  public override async getAll(fieldsFilter?: Partial<Model>): Promise<Model[]> {
    await this.checkProbe();
    this.keepsAll = true;
    return super.getAll(fieldsFilter);
  }

  protected override hasAllLocally(): boolean {
    return this.readCursor() !== null && this.hasAll();
  }

  protected override onFullSync(): void {
    this.writeCoverage({ ...EMPTY, ranges: addRange([], ALL_TIME), undated: true });
  }

  protected override shouldKeep(model: Model): boolean {
    if (this.keepsAll) return true;
    const date = this.getDate(model);
    return !!date && [...this.held].some((range) => contains(range, date));
  }

  /** Not the whole collection: it would be read again whenever the app is opened after a while. */
  protected override async createListenerQuery(): Promise<Query<any, DocumentData>> {
    // Before anything arrives: the listener could bring back the document it looks for
    await this.checkProbe();
    await this.ensureCursor();
    return this.createUpdatedSinceQuery(this.readCursor()!);
  }

  // ---- Server

  /**
   * Nothing was read yet, so there is nothing to bring up to date: only what changes from now
   * on. Taken before any period is read.
   * @returns whether it was the first time.
   */
  private ensureCursor(): Promise<boolean> {
    return this.readCursor() ? Promise.resolve(false) : this.starting ??= this.createCursor().finally(() => { this.starting = null; });
  }

  private async createCursor(): Promise<boolean> {
    const sources = await this.createNewestQueries(getCursorLimit());
    const newest = await Promise.all(sources.map((source) => this.fetch(source)));
    if (newest.some((snap) => snap.metadata.fromCache)) throw new Error("The server did not answer");
    ProjectStorage.remove(this.coverageKey);
    await this.advanceCursor(newest.flatMap((snap) => snap.docs));
    return true;
  }

  /**
   * Brings what changed since the last time, in any period. With the listener open it has
   * already arrived.
   * @returns whether the server answered.
   */
  private syncRecent(): Promise<boolean> {
    if (this.hasSynced && this.isConfirmed()) return Promise.resolve(true);
    this.recentSync ??= (async () => {
      await this.checkProbe();
      if (await this.ensureCursor()) return true;
      const sync = this.syncWithServer();
      this.publishInBackground(sync);
      const { snap } = await sync;
      this.hasRecent = snap.docs.length > 0;
      return !snap.metadata.fromCache;
    })().catch(() => false).then((isConfirmed) => {
      this.recentSync = null;
      if (isConfirmed) this.hasSynced = true;
      return isConfirmed;
    });
    return this.recentSync;
  }

  /** @param isRecent result of syncRecent(), for several periods read in a row. */
  private async download(range: DateRange, isRecent?: boolean): Promise<{ result: LoadResult; changed: boolean }> {
    const missing = () => this.hasAll() ? [] : findMissing(this.readCoverage().ranges, range);
    if (isOffline()) {
      const left = missing();
      return { result: { complete: left.length === 0, confirmed: false, missing: left }, changed: false };
    }

    isRecent ??= await this.syncRecent();
    const source = this.createRangeQuery(range);
    const wanted = missing();
    for (const part of wanted) {
      const snap = await this.fetch(this.createRangeQuery(part)).catch(this.toNull);
      if (!snap || snap.metadata.fromCache) {
        return { result: { complete: missing().length === 0, confirmed: false, missing: missing() }, changed: true };
      }
      this.cover(part, snap.docs[0]?.id);
    }
    const confirmed = isRecent && !hasPending(await getDocsFromCache(source));
    // The recent changes may be in this period
    return { result: { complete: true, confirmed, missing: [] }, changed: this.hasRecent || wanted.length > 0 };
  }

  private async fetch(source: Query<any, DocumentData>): Promise<QuerySnapshot<any>> {
    const snap = await getDocs(source);
    addResourceUse({ db: { remote: { queryReads: 1, docReads: snap.metadata.fromCache ? 0 : snap.docs.length } } });
    return snap;
  }

  /** Entries without a date are found by exclusion. Null when it was not possible to tell. */
  private async downloadUndated(): Promise<DocumentSnap[] | null> {
    try {
      if (!this.readCoverage().undated && !this.hasAll()) {
        const [all, dated] = await Promise.all([this.count(this.ref), this.count(this.createRangeQuery(ALL_TIME))]);
        if (all !== dated && (await this.fetch(this.ref)).metadata.fromCache) return null;
        this.writeCoverage({ ...this.readCoverage(), undated: true });
      }
      const { docs } = await getDocsFromCache(this.ref);
      const dates = await Promise.all(docs.map((document) => this.readDate(document.data())));
      return docs.filter((_, index) => !dates[index]);
    } catch (error) {
      console.warn(`Could not look for undated entries in ${this.collectionName}`, error);
      return null;
    }
  }

  private async count(source: Query<any, DocumentData>): Promise<number> {
    const { count } = (await getCountFromServer(source)).data();
    addResourceUse({ db: { remote: { queryReads: 1, docReads: Math.max(1, Math.ceil(count / 1000)) } } });
    return count;
  }

  private toNull = (error: unknown): null => {
    console.warn(`Could not read ${this.collectionName}`, error);
    return null;
  };

  // ---- Queries

  /** Dates are stored encrypted, under one of two keys, or in plain text in old documents. */
  private createRangeQuery(range: DateRange): Query<any, DocumentData> {
    return query(this.ref, or(...this.createRangeConditions(range)));
  }

  private createRangeConditions({ start, end }: DateRange) {
    const field = this.dateField;
    const starts = this.queryEncryptor?.encodeForQuery(start) ?? [];
    const ends = this.queryEncryptor?.encodeForQuery(end) ?? [];
    return [
      and(where(field, ">=", Timestamp.fromDate(start)), where(field, "<=", Timestamp.fromDate(end))),
      ...starts.map((from, index) => and(where(field, ">=", from), where(field, "<=", ends[index]))),
    ];
  }

  private createInvoiceMonthQuery(year: number, month: number): Query<any, DocumentData> {
    const years = this.queryEncryptor?.encodeForQuery(year) ?? [];
    const months = this.queryEncryptor?.encodeForQuery(month) ?? [];
    return query(this.ref, or(
      and(where("year", "==", year), where("month", "==", month)),
      ...years.map((value, index) => and(where("year", "==", value), where("month", "==", months[index]))),
    ));
  }

  /** May include entries of other periods: a number under one key may be another date under the other. */
  private async readLocalRange(range: DateRange): Promise<DocumentSnap[]> {
    const { docs } = await getDocsFromCache(this.createRangeQuery(range));
    addResourceUse({ db: { local: { queryReads: 1, docReads: docs.length } } });
    return docs;
  }

  private async readDate(data: DocumentData): Promise<Date | undefined> {
    const value = data[this.dateField];
    if (value === undefined || value === null) return undefined;
    const read = data.encrypted && !(value instanceof Timestamp)
      ? (await this.queryEncryptor!.decrypt({ value, encrypted: data.encrypted })).value
      : value;
    const date = read instanceof Timestamp ? read.toDate() : read;
    return date instanceof Date && !Number.isNaN(date.getTime()) ? date : undefined;
  }

  // ---- Memory

  private async keep(docs: DocumentSnap[], range: DateRange, at: number): Promise<void> {
    for (const model of await this.decode(docs)) {
      if (contains(range, this.getDate(model))) this.applyToCache(model, at);
    }
    this.postQueryProcess([]);
  }

  /** @returns false when the visitor ended the walk. */
  private async visitDocs(docs: DocumentSnap[], range: DateRange | null, visit: WalkVisitor<Model>): Promise<boolean> {
    const models = (await this.decode(docs))
      .filter((model) => !model._deletedAt && (!range || contains(range, this.getDate(model))))
      .sort((a, b) => (this.getDate(b)?.getTime() ?? 0) - (this.getDate(a)?.getTime() ?? 0));
    this.postQueryProcess([]);
    return models.length === 0 || await visit(models) !== false;
  }

  // ---- What is on the device

  private get coverageKey() { return `coverage.${this.collectionName}`; }

  private hasAll(): boolean {
    const { ranges, undated } = this.readCoverage();
    return undated && findMissing(ranges, ALL_TIME).length === 0;
  }

  private readCoverage(): Coverage {
    // Without a cursor changes may have been missed
    if (!this.readCursor()) return EMPTY;
    try {
      return { ...EMPTY, ...JSON.parse(ProjectStorage.get(this.coverageKey) || "{}") };
    } catch {
      return EMPTY;
    }
  }

  private writeCoverage(coverage: Coverage): void {
    if (this.isClosed) return;
    ProjectStorage.set(this.coverageKey, JSON.stringify(coverage));
  }

  private cover(range: DateRange, probe?: string): void {
    const coverage = this.readCoverage();
    this.writeCoverage({
      ...coverage,
      ranges: addRange(coverage.ranges, range),
      probe: coverage.probe ?? probe,
    });
  }

  /** Once per session: the browser may erase the Firestore cache and keep this record. */
  private checkProbe(): Promise<void> {
    this.probed ??= (async () => {
      const { probe } = this.readCoverage();
      const isHere = probe
        ? (await getDocFromCache(doc(this.ref, probe)).catch(() => null))?.exists()
        // Covered while there was nothing: any document tells that the cache was not erased
        : !(await getDocsFromCache(query(this.ref, limit(1)))).empty;
      if (!isHere) ProjectStorage.remove(this.coverageKey);
    })();
    return this.probed;
  }

}

type DocumentSnap = QuerySnapshot<any>["docs"][number];

const hasPending = (snap: QuerySnapshot<any>) => snap.docs.some((document) => document.metadata.hasPendingWrites);
const maxDate = (a: Date, b: Date) => (a > b ? a : b);
const minDate = (a: Date, b: Date) => (a < b ? a : b);

/** First instant of the financial month of the date, in the time zone of this device. */
function startOfMonth(date: Date): Date {
  const { day } = readLocalFinancialMonth();
  const isBefore = date < new Date(date.getFullYear(), date.getMonth(), day);
  return new Date(date.getFullYear(), date.getMonth() - (isBefore ? 1 : 0), day);
}

/** Last instant of the financial month of the date. */
function endOfMonth(date: Date): Date {
  const start = startOfMonth(date);
  return new Date(new Date(start.getFullYear(), start.getMonth() + 1, start.getDate()).getTime() - 1);
}
