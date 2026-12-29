import {
  collection, deleteField, doc, DocumentData, getDoc, getDocs, getFirestore, increment, onSnapshot,
  setDoc, WriteBatch, writeBatch,
} from "firebase/firestore";

import { ProjectStorage } from "@utils/ProjectStorage";
import { Collections } from "../firebase/Collections";
import type Encryptor from "../crypt/Encryptor";
import { EVERY_MONTH } from "./coverage";
import {
  configKey, deviceTimeZone, FinancialMonthConfig, readLocalFinancialMonth, toFinancialMonth,
} from "./financialMonth";

/**
 * Balances at the end of the closed financial months, one document per account. A closed
 * month only changes when an entry of it or of an earlier month changes, so its balance opens
 * the next month without reading the history again:
 *
 *   changes:  { "<config>": { "AAAA-MM": times an entry of that month changed } }
 *   balances: { "AAAA-MM": encrypted SavedBalance }
 *   cleared:  times the balances were all erased
 *
 * Each change of an entry increments the counter of its month, in the same batch. A balance
 * keeps the counters it was computed with and is only valid while they are the same. This
 * refuses balances the changing device did not know about, and those computed from old data,
 * whatever the order things reach the server.
 *
 * A device that still has another configuration counts under it, where the months have other
 * limits: any change there refuses every balance.
 */
interface SavedBalance {
  /** Thousandths, without the initial balance. */
  units: number;
  month: string;
  config: string;
  timeZone: string;
  version: number;
  counted: string;
}

export interface AccountBalances {
  accountId: string;
  /** Only the ones still valid, in thousandths and without the initial balance. */
  months: Record<string, number>;
  /** False when new balances cannot be saved now. */
  canSave: boolean;
  /**
   * What getRevision() was at the moment these balances were checked. Asking for it after
   * open() could already include a change that these balances do not have.
   */
  getRevision(month: string): string;
}

export type BalanceChange = { accountId: string; month: string };
type Counters = Record<string, number>;

/** Change it whenever the calculation changes: older balances are then ignored. */
const CALCULATION_VERSION = 1;
const COLLECTION = "BalanceSnapshots";
/** Document with the counters that apply to every account. */
const ALL_ACCOUNTS = "_all";
/** Before any real month: a change here affects all of them. */
const ANY_MONTH = "0000-00";
/** For changes of an entry whose previous version is not known. */
export const UNKNOWN_CHANGE = `${ALL_ACCOUNTS}/${ANY_MONTH}`;

const FIRST_READ_TIMEOUT_MS = 10_000;
const OWN_CHANGE_TIMEOUT_MS = 3_000;
const POLL_MS = 50;

const isCounters = (value: unknown): value is Counters => typeof value === "object" && value !== null;
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

export default class BalanceSnapshotsRepository {
  private db = getFirestore();
  private ref;
  private documents: Map<string, DocumentData> | null = null;
  private confirmed = false;
  private pending = false;
  private denied = false;
  private unsubscribe?: () => void;
  private wasLeft = false;
  private listeners = new Set<() => void>();
  /** Counters changed here, by "account/month/config", with the value the listener has not told yet. */
  private unseen = new Map<string, number>();
  /** Changes of this session, seen or made here, by "account/month". */
  private localChanges = new Map<string, number>();
  private countListeners = new Set<(month: string, before: string, after: string) => void>();
  private changeListeners = new Set<(changes: BalanceChange[] | null) => void>();
  /** The counters each object returned by open() was read with. */
  private opened = new WeakMap<AccountBalances, { document: DocumentData; all: DocumentData; config: FinancialMonthConfig }>();

  constructor(private uid: string, private encryptor: Encryptor) {
    this.ref = collection(this.db, `${Collections.Users}/${uid}/${COLLECTION}`);
  }

  /** Called when any saved balance may have changed, here or on another device. */
  public addUpdatedEventListenner(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** The months whose balance changed because of an entry. Null when it cannot be told. */
  public addBalanceChangeListener(listener: (changes: BalanceChange[] | null) => void): () => void {
    this.changeListeners.add(listener);
    return () => { this.changeListeners.delete(listener); };
  }

  public notifyChanges(keys: string[]): void {
    if (keys.length === 0) return;
    for (const key of keys) this.localChanges.set(key, (this.localChanges.get(key) ?? 0) + 1);
    const changes = keys.includes(UNKNOWN_CHANGE) ? null : keys.map((key) => {
      const [accountId, month] = key.split("/");
      return { accountId, month };
    });
    this.changeListeners.forEach((listener) => listener(changes));
  }

  /**
   * Identifies the entries the balance of a month comes from. A balance kept in memory is only
   * good while this is the same as when its calculation started: it changes with any entry of
   * that month or before, from here or from another device, even without access to the server.
   */
  public getRevision(accountId: string, month: string): string {
    return this.takeRevision(accountId)(month);
  }

  /** The revision of any month, as of now. */
  private takeRevision(accountId: string): (month: string) => string {
    const config = readLocalFinancialMonth();
    const document = this.getDocument(accountId);
    const all = this.getDocument(ALL_ACCOUNTS);
    const changes = [...this.localChanges]
      .map(([key, count]) => ({ account: key.split("/")[0], month: key.split("/")[1], count }))
      .filter(({ account }) => account === accountId || account === ALL_ACCOUNTS);
    return (until) => {
      const here = sum(changes.filter(({ month }) => month <= until).map(({ count }) => count));
      return `${JSON.stringify(config)} ${countUntil(until, document, all, config)} ${here}`;
    };
  }

  /** The server took an entry without its counter: the balances cannot be trusted until they are all discarded. */
  public onRefused(): void {
    ProjectStorage.remove(this.acceptedKey);
    ProjectStorage.set(this.missedKey, "true");
    this.listeners.forEach((listener) => listener());
  }

  /** Key of a change, for getRelatedKeys(). Without a usable date it affects every balance. */
  public toChangeKey(accountId: string, date: unknown): string {
    const usable = date instanceof Date && date.getFullYear() >= 1 && date.getFullYear() <= 9999;
    return `${accountId}/${usable ? toFinancialMonth(date, readLocalFinancialMonth()) : ANY_MONTH}`;
  }

  /**
   * The saved balances that are still valid. Offline, according to this device, including the
   * changes it has not sent yet. The counters are read here: entries read after this are at
   * least as new, which is what save() needs.
   */
  public async open(accountIds: string[]): Promise<Map<string, AccountBalances>> {
    this.start();
    const deadline = Date.now() + FIRST_READ_TIMEOUT_MS;
    const isWaiting = () => (!this.documents || (!this.isLive() && !isOffline())) && !this.denied && !this.wasLeft && Date.now() < deadline;
    while (isWaiting()) await sleep(POLL_MS);

    const decoded = await Promise.all(accountIds.map(async (accountId) => (
      Promise.all(Object.values(this.getDocument(accountId).balances ?? {}).map(async (text) => ({ text, balance: await this.decode(text) })))
    )));

    // Decrypting takes a while: from here on nothing may wait, or a counter that arrives in the
    // middle would be compared with the document of before it
    const config = readLocalFinancialMonth();
    // The months of the entries on this device have other limits
    const isSameZone = config.timeZone === deviceTimeZone();
    const canSave = isSameZone && this.isLive() && !isOffline();
    const canUse = isSameZone && !ProjectStorage.get(this.missedKey);
    const all = this.getDocument(ALL_ACCOUNTS);
    return new Map(accountIds.map((accountId, index) => {
      const document = this.getDocument(accountId);
      const months: Record<string, number> = {};
      // Deleting everything also deletes the counters that would refuse what was decrypted
      const present = new Set(Object.values(document.balances ?? {}));
      for (const { text, balance } of canUse ? decoded[index] : []) {
        if (balance && present.has(text) && this.isValid(balance, document, all, config) && !this.hasUnseen(accountId, balance.month))
          months[balance.month] = balance.units;
      }
      const result: AccountBalances = { accountId, months, canSave, getRevision: this.takeRevision(accountId) };
      this.opened.set(result, { document, all, config });
      return [accountId, result] as const;
    }));
  }

  /**
   * Saves balances of closed months. The entries must have been confirmed by the server after
   * open(): see `confirmed` in LoadResult.
   * @returns whether the server stored them. Never throws: the balance does not depend on it.
   */
  public async save(balances: AccountBalances, months: Record<string, number>): Promise<boolean> {
    const opened = this.opened.get(balances);
    if (!opened || !balances.canSave) return false;
    try {
      const { accountId } = balances;
      const { document, all, config } = opened;
      const encoded = await Promise.all(Object.entries(months)
        .filter(([month, units]) => month < toFinancialMonth(new Date(), config) && Number.isSafeInteger(units))
        .map(async ([month, units]) => {
          const counted = countUntil(month, document, all, config);
          return { month, counted, text: await this.encode(month, units, counted, config) };
        }));

      // Encrypting takes a while: from here to the write nothing may wait. Leaving the account
      // stops the listener, so what was still being saved is dropped
      if (isOffline() || !this.isLive()) return false;
      if (JSON.stringify(config) !== JSON.stringify(readLocalFinancialMonth())) return false;
      const isCurrent = (month: string, counted: string) => !this.hasUnseen(accountId, month)
        // An entry changed since open(): it would be refused when read
        && counted === countUntil(month, this.getDocument(accountId), this.getDocument(ALL_ACCOUNTS), config);
      const texts = Object.fromEntries(encoded
        .filter(({ month, counted }) => isCurrent(month, counted))
        .map(({ month, text }) => [month, text]));
      if (Object.keys(texts).length === 0) return false;
      await setDoc(doc(this.ref, accountId), { balances: texts }, { merge: true });
      return true;
    } catch (error) {
      console.error("Could not save the monthly balances", error);
      return false;
    }
  }

  /** A new account has no entries: without this, its first balance would read all the history. */
  public async saveOpening(accountId: string): Promise<void> {
    if (!this.canInvalidate()) return;
    const config = readLocalFinancialMonth();
    const [year, month] = toFinancialMonth(new Date(), config).split("-").map(Number);
    const last = new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 7);
    const counted = countUntil(last, {}, this.getDocument(ALL_ACCOUNTS), config);
    const text = await this.encode(last, 0, counted, config);
    // The person may have left while it was encrypted
    if (!this.unsubscribe) return;
    await setDoc(doc(this.ref, accountId), { balances: { [last]: text } }, { merge: true });
  }

  /** Discards every balance of the account, for example when one differs from the direct sum. */
  public async invalidate(accountId: string): Promise<void> {
    this.notifyChanges([`${accountId}/${ANY_MONTH}`]);
    if (!this.canInvalidate()) return;
    const batch = writeBatch(this.db);
    this.addInvalidation(batch, new Set([`${accountId}/${ANY_MONTH}`]));
    await batch.commit();
  }

  /** Of every account. Stays in the queue after the changes already there. */
  public discardAll(): void {
    this.notifyChanges([UNKNOWN_CHANGE]);
    if (!this.canInvalidate()) return;
    const batch = writeBatch(this.db);
    this.addInvalidation(batch, new Set([UNKNOWN_CHANGE]));
    batch.commit().catch((error) => {
      this.forgetInvalidation(new Set([UNKNOWN_CHANGE]));
      console.error("Could not discard the monthly balances", error);
    });
  }

  /**
   * Whether the server accepts this collection: a refusal would take the entry of the same
   * batch with it, and offline that only shows up later. The answer is remembered. While
   * it is not known, the change is noted and every balance is discarded once it is.
   */
  public canInvalidate(): boolean {
    if (ProjectStorage.get(this.acceptedKey)) return true;
    ProjectStorage.set(this.missedKey, "true");
    this.start();
    return false;
  }

  /** Adds one write per account to the batch of the change. */
  public addInvalidation(batch: WriteBatch, keys: Set<string>): void {
    const config = configKey(readLocalFinancialMonth());
    const changes = new Map<string, string[]>();
    for (const key of keys) {
      const [accountId, month] = key.split("/");
      changes.set(accountId, [...(changes.get(accountId) ?? []), month]);
      const counter = `${key}/${config}`;
      this.unseen.set(counter, Math.max(this.unseen.get(counter) ?? 0, this.getCounter(counter)) + 1);
    }
    changes.forEach((months, accountId) => {
      const first = months.reduce((a, b) => (a < b ? a : b));
      const affected = Object.keys(this.getDocument(accountId).balances ?? {}).filter((month) => month >= first);
      batch.set(doc(this.ref, accountId), {
        changes: { [config]: Object.fromEntries(months.map((month) => [month, increment(1)])) },
        ...(affected.length > 0 && {
          balances: Object.fromEntries(affected.map((month) => [month, deleteField()])),
        }),
      }, { merge: true });
    });
  }

  /** After the financial month changed: the balances of the previous one are already refused. */
  public async clear(): Promise<void> {
    if (!this.canInvalidate()) return;
    const current = configKey(readLocalFinancialMonth());
    const { docs } = await getDocs(this.ref);
    if (docs.length === 0) return;
    const batch = writeBatch(this.db);
    for (const document of docs) {
      const others = Object.keys(document.data().changes ?? {}).filter((config) => config !== current);
      batch.set(doc(this.ref, document.id), {
        balances: deleteField(),
        cleared: increment(1),
        ...(others.length > 0 && { changes: Object.fromEntries(others.map((config) => [config, deleteField()])) }),
      }, { merge: true });
    }
    await batch.commit();
    this.unseen.clear();
  }

  /** The write failed: its counters will never be told. */
  public forgetInvalidation(keys: Set<string>): void {
    const config = configKey(readLocalFinancialMonth());
    keys.forEach((key) => this.unseen.delete(`${key}/${config}`));
  }

  private getCounter(counter: string): number {
    const [accountId, month, config] = counter.split("/");
    return this.getDocument(accountId).changes?.[config]?.[month] ?? 0;
  }

  /** Until the listener tells a change made here, the saved balances still look valid. */
  private hasUnseen(accountId: string, until: string): boolean {
    for (const [key, count] of this.unseen) {
      if (this.getCounter(key) >= count) this.unseen.delete(key);
    }
    return [...this.unseen.keys()].some((key) => {
      const [changedAccount, month] = key.split("/");
      return (changedAccount === accountId || changedAccount === ALL_ACCOUNTS) && month <= until;
    });
  }

  /** Reads the counters a transaction changed: the listener would tell them a little later. */
  public async refresh(keys: Set<string>): Promise<void> {
    if (!this.documents || !ProjectStorage.get(this.acceptedKey)) return;
    const ids = new Set([...keys].map((key) => key.split("/")[0]));
    await Promise.all([...ids].map(async (id) => {
      const snap = await getDoc(doc(this.ref, id)).catch(() => null);
      if (!snap?.exists() || snap.metadata.fromCache || !this.documents) return;
      // The listener may have told something newer while this was on its way
      if (!hasLowerCounter(snap.data(), this.getDocument(id))) this.documents.set(id, snap.data());
    }));
  }

  /**
   * For when all the entries were deleted too. Only a counter stays: without it, a balance that
   * was being calculated from the deleted entries would be saved later and look valid.
   */
  public async deleteAll(): Promise<void> {
    if (!this.canInvalidate()) return;
    const { docs } = await getDocs(this.ref);
    const batch = writeBatch(this.db);
    docs.filter(({ id }) => id !== ALL_ACCOUNTS).forEach(({ id }) => batch.delete(doc(this.ref, id)));
    batch.set(doc(this.ref, ALL_ACCOUNTS), { cleared: increment(1) }, { merge: true });
    await batch.commit();
    this.unseen.clear();
  }

  /**
   * How many times entries of the month, or of EVERY_MONTH, changed, in any account. Null when not confirmed by
   * the server now. While it is the same, entries of that month read before are still right.
   */
  public getChangeCount(month: string): string | null {
    if (!this.documents || !this.isLive() || isOffline()) return null;
    const config = readLocalFinancialMonth();
    const counts = [...this.documents.values()].map((document) => {
      const { [configKey(config)]: own = {}, ...others } = document.changes ?? {};
      const count = month === EVERY_MONTH ? countAll({ ...own, [ANY_MONTH]: 0 }) : own[month] ?? 0;
      return [count, own[ANY_MONTH] ?? 0, countAll(others), document.cleared ?? 0];
    });
    return [0, 1, 2, 3].map((index) => sum(counts.map((count) => count[index]))).join("+");
  }

  public addCountListener(listener: (month: string, before: string, after: string) => void): void {
    this.countListeners.add(listener);
  }

  /** Runs a write of this device and tells how it changed the counts, if nothing else did meanwhile. */
  public async followOwnChanges<T>(keys: Set<string>, write: () => Promise<T>): Promise<T> {
    const months = [...keys].map((key) => key.split("/")[1]);
    const before = new Map([...new Set(months), EVERY_MONTH].map((month) => [month, this.getChangeCount(month)]));
    const result = await write();
    if (!months.includes(ANY_MONTH)) void this.tellOwnChanges(months, before);
    return result;
  }

  private async tellOwnChanges(months: string[], before: Map<string, string | null>): Promise<void> {
    const deadline = Date.now() + OWN_CHANGE_TIMEOUT_MS;
    // Runs after the write resolved: the account may be left meanwhile
    const isRunning = () => this.unsubscribe !== undefined;
    for (const [month, previous] of before) {
      if (previous === null) continue;
      const [count, ...others] = previous.split("+");
      const expected = [Number(count) + months.filter((item) => month === EVERY_MONTH || item === month).length, ...others].join("+");
      // The listener tells the new counters a little after the write is confirmed
      while (isRunning() && this.getChangeCount(month) !== expected && Date.now() < deadline && !isOffline()) await sleep(POLL_MS);
      if (!isRunning()) return;
      if (this.getChangeCount(month) === expected) this.countListeners.forEach((listener) => listener(month, previous, expected));
    }
  }

  public start(): void {
    if (this.unsubscribe || this.denied || this.wasLeft) return;
    // Metadata tells when the server confirmed what came from the local cache
    this.unsubscribe = onSnapshot(this.ref, { includeMetadataChanges: true }, (snapshot) => {
      const isFirst = !this.documents;
      this.documents = new Map(snapshot.docs.map((document) => [document.id, document.data()]));
      this.confirmed = !snapshot.metadata.fromCache;
      this.pending = snapshot.metadata.hasPendingWrites;
      if (this.confirmed) this.onAccepted();
      if (isFirst || snapshot.docChanges().length > 0) this.listeners.forEach((listener) => listener());
    }, (error) => {
      console.error("Monthly balances are not available", error);
      this.disconnect();
      if ((error as { code?: string }).code !== "permission-denied") return;
      this.denied = true;
      ProjectStorage.remove(this.acceptedKey);
    });
  }

  /** The account was left, for good: a calculation still running must not listen or save again. */
  public stop(): void {
    this.wasLeft = true;
    this.disconnect();
  }

  private disconnect(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.confirmed = false;
  }

  private get acceptedKey() { return `balanceSnapshots.accepted.${this.uid}`; }
  private get missedKey() { return `balanceSnapshots.missed.${this.uid}`; }

  private onAccepted(): void {
    if (!ProjectStorage.get(this.acceptedKey)) ProjectStorage.set(this.acceptedKey, "true");
    if (!ProjectStorage.get(this.missedKey)) return;
    ProjectStorage.remove(this.missedKey);
    const batch = writeBatch(this.db);
    this.addInvalidation(batch, new Set([UNKNOWN_CHANGE]));
    batch.commit().catch((error) => {
      this.forgetInvalidation(new Set([UNKNOWN_CHANGE]));
      ProjectStorage.set(this.missedKey, "true");
      console.error("Could not discard the monthly balances", error);
    });
  }

  private isLive(): boolean {
    return this.confirmed && !this.pending && !ProjectStorage.get(this.missedKey);
  }

  private getDocument(id: string): DocumentData {
    return this.documents?.get(id) ?? {};
  }

  private isValid(balance: SavedBalance, document: DocumentData, all: DocumentData, config: FinancialMonthConfig): boolean {
    return balance.version === CALCULATION_VERSION
      && balance.config === configKey(config)
      && balance.timeZone === config.timeZone
      && balance.counted === countUntil(balance.month, document, all, config);
  }

  /** As text, because only strings are encrypted with AES-GCM. */
  private async encode(month: string, units: number, counted: string, config: FinancialMonthConfig): Promise<string> {
    const balance: SavedBalance = {
      units, month, config: configKey(config), timeZone: config.timeZone, version: CALCULATION_VERSION, counted,
    };
    return (await this.encryptor.encrypt({ text: JSON.stringify(balance) })).text;
  }

  private async decode(text: unknown): Promise<SavedBalance | null> {
    if (typeof text !== "string") return null;
    try {
      const json = await this.encryptor.decryptText(text);
      return json === null ? null : JSON.parse(json);
    } catch {
      return null;
    }
  }
}

/** Counters only go up, except when they are all erased, which only the listener tells. */
function hasLowerCounter(read: DocumentData, known: DocumentData): boolean {
  if ((read.cleared ?? 0) < (known.cleared ?? 0)) return true;
  return Object.entries(known.changes ?? {}).some(([config, counters]) => isCounters(counters)
    && Object.entries(counters).some(([month, count]) => (read.changes?.[config]?.[month] ?? 0) < count));
}

const countAll = (changes: Record<string, unknown>) => sum(Object.values(changes)
  .flatMap((counters) => isCounters(counters) ? Object.values(counters) : [Number(counters) || 0]));

/** Everything that, when it changes, means the balance of the month may be another. */
function countUntil(month: string, document: DocumentData, all: DocumentData, config: FinancialMonthConfig): string {
  return [document, all].map(({ changes = {}, cleared = 0 }) => {
    const { [configKey(config)]: own = {}, ...others } = changes;
    const until = sum(Object.entries(own as Counters).filter(([key]) => key <= month).map(([, count]) => count));
    return `${until}+${countAll(others)}+${cleared}`;
  }).join("|");
}

const isOffline = () => navigator.onLine === false;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
