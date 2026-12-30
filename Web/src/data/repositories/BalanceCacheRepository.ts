import {
  collection, deleteField, doc, DocumentData, getDocs, getDocsFromCache, getFirestore, onSnapshot, setDoc, WriteBatch, writeBatch,
} from "firebase/firestore";

import { CARD_CACHE_PREFIX } from "@models";
import { Collections } from "../firebase/Collections";
import type Encryptor from "../crypt/Encryptor";
import { configKey, deviceTimeZone, FinancialMonthConfig, readLocalFinancialMonth, toFinancialMonth } from "./financialMonth";

/**
 * Cache of the balances at the end of each financial month, up to the current one. One document per account:
 *
 *   balances: { "AAAA-MM": encrypted SavedBalance }
 *
 * The batch that writes an entry also erases the balances from its month on. There is never a month
 * without the ones before it: what comes after a gap is not used.
 *
 * It also keeps, in a document per card, the total of the purchases of each invoice month, in cents. Each
 * one stands alone and only a purchase of that month erases it.
 */
interface SavedBalance {
  /** Thousandths, without the initial balance. */
  units: number;
  month: string;
  config: string;
  timeZone: string;
  version: number;
  /** Only to be looked at: it decides nothing. */
  calculatedAt?: string;
}

/** By month. Of an account: in thousandths and without the initial balance. Of a card: in cents. */
export type MonthlyBalances = Record<string, number>;

/** Change it whenever the calculation or the format changes: older balances are then ignored. */
const CALCULATION_VERSION = 2;
const COLLECTION = "BalanceCache";
/** Before any real month: a change here affects all of them. */
const ANY_MONTH = "0000-00";
const MAX_ERASED_MONTHS = 240;
const SERVER_TIMEOUT_MS = 10_000;
const POLL_MS = 50;

export default class BalanceCacheRepository {
  private db = getFirestore();
  private ref;
  /** What the listener has is what the server has, with nothing of this device waiting to be sent. */
  private isLive = false;
  private unsubscribe?: () => void;
  private wasLeft = false;
  private listeners = new Set<() => void>();
  private changes = 0;

  constructor(uid: string, private encryptor: Encryptor) {
    this.ref = collection(this.db, `${Collections.Users}/${uid}/${COLLECTION}`);
  }

  /** Called when any balance may have changed, here or on another device. */
  public addUpdatedEventListenner(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** An entry changes on this device: called before the write, and again when it can be read. */
  public notifyChanges(keys: string[]): void {
    if (keys.length === 0) return;
    this.changes++;
    this.listeners.forEach((listener) => listener());
  }

  /** Changes with any entry changed here and with the financial month: what was being summed may be of before it. */
  public getRevision(): string {
    return `${this.changes} ${JSON.stringify(readLocalFinancialMonth())}`;
  }

  /** Key of a change, for getRelatedKeys(). Without a usable date it affects every balance. */
  public toChangeKey(accountId: string, date: unknown): string {
    const usable = date instanceof Date && date.getFullYear() >= 1 && date.getFullYear() <= 9999;
    return `${accountId}/${usable ? toFinancialMonth(date, readLocalFinancialMonth()) : ANY_MONTH}`;
  }

  /**
   * The balances of each account, waiting for the server to say whether another device changed them.
   * @param options.localOnly what is on this device, at once.
   * @returns `canSave` false when the server did not answer: what is summed over them may be old.
   */
  public async open(
    accountIds: string[], { localOnly = false }: { localOnly?: boolean } = {}
  ): Promise<{ months: Map<string, MonthlyBalances>; canSave: boolean }> {
    this.start();
    const deadline = Date.now() + SERVER_TIMEOUT_MS;
    while (!localOnly && !this.isLive && !isOffline() && !this.wasLeft && Date.now() < deadline) await sleep(POLL_MS);
    // Not what the listener told last: a write of this device is here before the listener tells it
    const stored = this.wasLeft ? [] : (await getDocsFromCache(this.ref)).docs;
    const documents = new Map(stored.map((document) => [document.id, document.data()]));
    const config = readLocalFinancialMonth();
    const canSave = !localOnly && this.canSave(config);
    const months = await Promise.all(accountIds.map(async (id) => [id, await this.decodeDocument(id, documents.get(id), config)] as const));
    return { months: new Map(months), canSave };
  }

  /**
   * Saves the balances of each account, all or nothing. Never throws: a balance does not depend on it.
   * @param revision of before they started to be summed.
   */
  public async save(balances: Map<string, MonthlyBalances>, revision: string): Promise<boolean> {
    try {
      const config = readLocalFinancialMonth();
      const encoded = await Promise.all([...balances].map(async ([accountId, months]) => {
        const texts = await Promise.all(Object.entries(months)
          .map(async ([month, units]) => [month, await this.encode(month, units, config)] as const));
        return [accountId, Object.fromEntries(texts)] as const;
      }));
      // Encrypting takes a while: from here to the write nothing may wait
      if (!this.canSave(config) || revision !== this.getRevision()) return false;
      const batch = writeBatch(this.db);
      encoded.forEach(([accountId, texts]) => batch.set(doc(this.ref, accountId), { balances: texts }, { merge: true }));
      await batch.commit();
      return true;
    } catch (error) {
      console.error("Could not save the monthly balances", error);
      return false;
    }
  }

  /** A new account has no entries: without this, its first balance would read all the history. */
  public async saveOpening(accountId: string): Promise<void> {
    const config = readLocalFinancialMonth();
    const month = addMonths(toFinancialMonth(new Date(), config), -1);
    const text = await this.encode(month, 0, config);
    // The person may have left while it was encrypted
    if (this.wasLeft) return;
    await setDoc(doc(this.ref, accountId), { balances: { [month]: text } }, { merge: true });
  }

  /** Adds to the batch of the change what erases the balances from its month on, or the total of a card of its month. */
  public addInvalidation(batch: WriteBatch, keys: Set<string>): void {
    const current = toFinancialMonth(new Date(), readLocalFinancialMonth());
    const first = new Map<string, string>();
    for (const key of keys) {
      const [id, month] = key.split("/");
      if (id.startsWith(CARD_CACHE_PREFIX)) batch.set(doc(this.ref, id), { balances: { [month]: deleteField() } }, { merge: true });
      else if (month < (first.get(id) ?? "9999-99")) first.set(id, month);
    }
    first.forEach((month, accountId) => {
      const isWhole = month <= addMonths(current, -MAX_ERASED_MONTHS);
      const erased: DocumentData = {};
      // One more: another device may already be in the next month
      if (!isWhole) for (let next = month; next <= addMonths(current, 1); next = addMonths(next, 1)) erased[next] = deleteField();
      batch.set(doc(this.ref, accountId), { balances: isWhole ? deleteField() : erased }, { merge: true });
    });
  }

  /** When all the entries were deleted, or the months have other limits. */
  public async deleteAll(): Promise<void> {
    this.notifyChanges([ANY_MONTH]);
    const { docs } = await getDocs(this.ref);
    const batch = writeBatch(this.db);
    docs.forEach(({ id }) => batch.delete(doc(this.ref, id)));
    await batch.commit();
  }

  public start(): void {
    if (this.unsubscribe || this.wasLeft) return;
    // Metadata tells when the server confirmed what came from the local cache
    this.unsubscribe = onSnapshot(this.ref, { includeMetadataChanges: true }, (snapshot) => {
      this.isLive = !snapshot.metadata.fromCache && !snapshot.metadata.hasPendingWrites;
      if (snapshot.docChanges().length > 0) this.listeners.forEach((listener) => listener());
    }, (error) => {
      console.error("Monthly balances are not available", error);
      this.disconnect();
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
    this.isLive = false;
  }

  /** On a device in another time zone the months of the entries have other limits. */
  private canSave(config: FinancialMonthConfig): boolean {
    return this.isLive && !isOffline() && config.timeZone === deviceTimeZone();
  }

  private async decodeDocument(id: string, document: DocumentData | undefined, config: FinancialMonthConfig): Promise<MonthlyBalances> {
    const months: MonthlyBalances = {};
    if (config.timeZone !== deviceTimeZone()) return months;
    const stored = Object.entries(document?.balances ?? {}).sort(([a], [b]) => (a < b ? -1 : 1));
    const decoded = await Promise.all(stored.map(([, text]) => this.decode(text)));
    let next: string | undefined;
    for (const balance of decoded) {
      const isValid = balance?.version === CALCULATION_VERSION && balance.config === configKey(config) && balance.timeZone === config.timeZone;
      if (next && (!isValid || balance.month !== next)) break;
      if (!isValid) continue;
      months[balance.month] = balance.units;
      // A total of a card does not come from the ones before it
      if (!id.startsWith(CARD_CACHE_PREFIX)) next = addMonths(balance.month, 1);
    }
    return months;
  }

  /** As text, because only strings are encrypted with AES-GCM. */
  private async encode(month: string, units: number, config: FinancialMonthConfig): Promise<string> {
    const balance: SavedBalance = {
      units, month, config: configKey(config), timeZone: config.timeZone, version: CALCULATION_VERSION,
      calculatedAt: new Date().toISOString(),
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

function addMonths(key: string, count: number): string {
  const [year, month] = key.split("-").map(Number);
  const index = year * 12 + month - 1 + count;
  return `${String(Math.floor(index / 12)).padStart(4, "0")}-${String(index % 12 + 1).padStart(2, "0")}`;
}

const isOffline = () => navigator.onLine === false;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
