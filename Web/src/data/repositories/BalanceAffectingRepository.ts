import { deleteField, doc, FieldValue, runTransaction, type DocumentData, type WriteBatch } from "firebase/firestore";

import type { DocumentModel } from "@models";
import type { WriteState } from "./BaseRepository";
import type BalanceSnapshotsRepository from "./BalanceSnapshotsRepository";
import { UNKNOWN_CHANGE } from "./BalanceSnapshotsRepository";
import PeriodRepository from "./PeriodRepository";

/** What an entry does to the balance of an account. */
export type BalanceEffect = { accountId?: string; date?: Date; value?: number; paid?: boolean };

/** Documents whose dates of creation and change are this close were just created. */
const CREATION_MS = 60_000;

/**
 * Collections whose documents are part of the account balances. Every write also discards
 * the saved balances it affects, in the same batch.
 */
export default abstract class BalanceAffectingRepository<Model extends DocumentModel> extends PeriodRepository<Model> {
  private balances?: BalanceSnapshotsRepository;
  /** Documents changed over the version of the listener, without asking the server. */
  private trusted = new Set<string>();

  /** Fields that change the balance. Writes without them do not affect it. */
  protected abstract readonly balanceFields: string[];
  protected abstract getBalanceEffect(model: Model): BalanceEffect;

  public setBalanceSnapshots(balances: BalanceSnapshotsRepository): void {
    this.balances = balances;
    this.getChangeCount = (month) => balances.getChangeCount(month);
    balances.addCountListener((month, before, after) => this.replaceCount(month, before, after));
  }

  protected override async getRelatedKeys(
    id: string, next: Model | DocumentData | null, merge: boolean, lookups: { remaining: number }
  ): Promise<string[]> {
    if (!this.balances) return [];
    const written = next && Object.entries(next).filter(([, value]) => value !== undefined);
    const isDeletion = !next;
    if (merge && !isDeletion && !written!.some(([field]) => this.balanceFields.includes(field))) return [];

    return this.findAffectedMonths(id, next, written, merge, lookups);
  }

  protected override canWriteRelated(): boolean {
    return this.balances!.canInvalidate();
  }

  /**
   * Changes a document from what it is on the server at that moment, writing only the fields
   * that became different, so changes of other devices to the other fields survive.
   *
   * Offline, or while the document has changes to be sent, it starts from the version of this
   * device and every balance is discarded, because the server may have another one.
   * @param change may run more than once. Returning the same object means no change; what it
   * throws rejects the promise and nothing is written.
   */
  protected async change(id: string, change: (current: Model | undefined) => Model): Promise<WriteState> {
    const local = await this.readStored(id);
    if (navigator.onLine === false || local?.isPending) return this.changeHere(id, local?.model, change);
    try {
      return await this.changeOnServer(id, change, true);
    } catch (error) {
      if ((error as { code?: string })?.code !== "unavailable") throw error;
      return this.changeHere(id, local?.model, change);
    }
  }

  private async changeOnServer(id: string, change: (current: Model | undefined) => Model, withBalances: boolean): Promise<WriteState> {
    const ref = doc(this.ref, id);
    let after: Model | null = null;
    let keys = new Set<string>();
    try {
      await runTransaction(this.db, async (transaction) => {
        after = null;
        const data = (await transaction.get(ref)).data();
        const before = data && await this.fromFirestore(id, data);
        const { next, fields } = this.applyChange(id, before, change);
        if (!fields) return;

        const writes = [...data ? await this.prepareUpgrade(id, data) : [], { data: await this.toFirestore(fields), merge: true }];
        writes.forEach((write) => transaction.set(ref, write.data, { merge: write.merge }));
        keys = new Set(before && this.isSameEffect(before, next) ? [] : this.toKeys(before, next));
        // A transaction has the set() that is used of a batch
        if (withBalances && keys.size > 0 && this.canWriteRelated()) this.addRelatedWrites(transaction as unknown as WriteBatch, keys);
        this.onRelatedChange(keys);
        after = next;
      });
    } catch (error) {
      this.onRelatedFailed(keys);
      const isRefused = (error as { code?: string })?.code === "permission-denied";
      if (!isRefused || !withBalances || keys.size === 0 || !this.canWriteRelated()) throw error;
      const state = await this.changeOnServer(id, change, false);
      this.onRelatedRefused();
      return state;
    }
    if (!after) return "synced";

    // Transactions do not write to the local cache
    const saved = await this.readFromServer(id) ?? after;
    this.applyToCache(saved);
    if (withBalances) await this.balances?.refresh(keys);
    this.onRelatedChange(keys);
    this.callEventListenners();
    return "synced";
  }

  private async changeHere(id: string, before: Model | undefined, change: (current: Model | undefined) => Model): Promise<WriteState> {
    const { fields } = this.applyChange(id, before, change);
    if (!fields) return "pending";
    const writes = before ? await this.prepareWrites(id, fields, true) : [{ data: await this.toFirestore(fields), merge: true }];
    return this.writeMerge(id, writes, new Set([UNKNOWN_CHANGE]));
  }

  /** `fields` is null when there is nothing to write. */
  private applyChange(id: string, before: Model | undefined, change: (current: Model | undefined) => Model) {
    if ((before as { encrypted?: unknown } | undefined)?.encrypted) {
      throw new Error(`${this.entityName} ${id} could not be decrypted and was not changed`);
    }
    // A copy: the function may change the object it receives
    const current = before && Object.assign(Object.create(Object.getPrototypeOf(before)), before) as Model;
    const next = change(current);
    if (next === current) return { next, fields: null };

    const old = (before ?? {}) as Record<string, unknown>;
    const values = next as unknown as Record<string, unknown>;
    const fields: DocumentData = {};
    for (const field of new Set([...Object.keys(old), ...Object.keys(values)])) {
      if (field === "id" || field === "_updatedAt") continue;
      if (values[field] === undefined) {
        if (old[field] !== undefined) fields[field] = deleteField();
      } else if (JSON.stringify(values[field]) !== JSON.stringify(old[field])) {
        fields[field] = values[field];
      }
    }
    return { next, fields: Object.keys(fields).length > 0 ? fields : null };
  }

  /** A change made here is already here: its month does not have to be read again because of it. */
  protected override async track<T>(related: Set<string>, write: () => Promise<T>): Promise<T> {
    if (!this.balances || related.size === 0) return super.track(related, write);
    return this.balances.followOwnChanges(related, () => super.track(related, write));
  }

  protected override onRelatedChange(keys: Set<string>): void {
    this.balances?.notifyChanges([...keys]);
  }

  /**
   * The listener said this device was up to date, but the server did not answer: the connection
   * was already lost, and another device may change the document before this gets there.
   */
  protected override onPending(ids: string[]): void {
    if (ids.some((id) => this.trusted.has(id))) this.balances?.discardAll();
  }

  protected override onRelatedFailed(keys: Set<string>): void {
    this.balances?.forgetInvalidation(keys);
  }

  protected override onRelatedRefused(): void {
    this.balances?.onRefused();
  }

  private async findAffectedMonths(
    id: string, next: Model | DocumentData | null, written: [string, unknown][] | null, merge: boolean, lookups: { remaining: number }
  ): Promise<string[]> {
    const before = await this.findPrevious(id, lookups);
    if (before === null || (before as { encrypted?: unknown } | undefined)?.encrypted) return [UNKNOWN_CHANGE];

    const after = written && (merge ? this.applyMerge(before, written) : next as Model);
    if (before && after && this.isSameEffect(before, after)) return [];
    return this.toKeys(before, after);
  }

  private applyMerge(before: Model | undefined, written: [string, unknown][]): Model {
    const after = Object.assign(new this.modelClass(), before) as unknown as Record<string, unknown>;
    for (const [field, value] of written) {
      // Encrypted collections only accept the removal of a field
      if (value instanceof FieldValue) delete after[field];
      else after[field] = value;
    }
    return after as unknown as Model;
  }

  /**
   * The version the server has now. Undefined when it does not exist, null when it cannot be
   * told: another device may have moved the entry to a month or account this one does not
   * know, whose balance would stay wrong. Then every balance is discarded.
   */
  private async findPrevious(id: string, lookups: { remaining: number }): Promise<Model | undefined | null> {
    const local = await this.readStored(id);
    if (this.createdIds.has(id) && (!local || local.isPending)) return local?.model;
    // The listener keeps this device up to date
    if (this.isConfirmed()) {
      if (local) {
        this.trusted.add(id);
        return local.model;
      }
      if (this.hasAllLocally()) return undefined;
    }
    if (navigator.onLine === false || lookups.remaining === 0) return null;
    lookups.remaining--;
    return this.readFromServer(id);
  }

  private toKeys(...models: (Model | null | undefined)[]): string[] {
    const keys = models.flatMap((model) => {
      const { accountId, date } = model ? this.getBalanceEffect(model) : {} as BalanceEffect;
      return accountId ? [this.balances!.toChangeKey(accountId, date)] : [];
    });
    return [...new Set(keys)];
  }

  /** Changes that came from other devices. */
  protected override onRemoteChange(before: Model | undefined, after: Model): void {
    if (!this.balances) return;
    if (before) {
      if (!this.isSameEffect(before, after)) this.balances.notifyChanges(this.toKeys(before, after));
      return;
    }
    const isNew = Math.abs(Number(after._updatedAt) - Number(after._createdAt)) < CREATION_MS;
    this.balances.notifyChanges(isNew ? this.toKeys(after) : [UNKNOWN_CHANGE]);
  }

  protected override addRelatedWrites(batch: WriteBatch, keys: Set<string>): void {
    this.balances?.addInvalidation(batch, keys);
  }

  public override async deleteAll(): Promise<void> {
    await super.deleteAll();
    await this.balances?.deleteAll();
  }

  private isSameEffect(before: Model, after: Model): boolean {
    const toText = (model: Model) => {
      const { accountId, date, value, paid } = this.getBalanceEffect(model);
      return JSON.stringify([accountId, Number(date), value, Boolean(paid), Boolean(model._deletedAt)]);
    };
    return toText(before) === toText(after);
  }
}
