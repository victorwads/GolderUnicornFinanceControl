import { deleteField, FieldValue, type DocumentData, type WriteBatch } from "firebase/firestore";

import type { DocumentModel } from "@models";
import type { WriteState } from "./BaseRepository";
import type BalanceCacheRepository from "./BalanceCacheRepository";
import PeriodRepository from "./PeriodRepository";

/** What a document does to a saved sum: to the balance of an account, or to the total of a card. */
export type BalanceEffect = { accountId?: string; date?: Date; value?: number; paid?: boolean };

/**
 * Collections whose documents are part of a saved sum. Every write also discards the sums it
 * affects, in the same batch.
 */
export default abstract class BalanceAffectingRepository<Model extends DocumentModel> extends PeriodRepository<Model> {
  private discarding?: Promise<void>;

  constructor(
    private readonly balances: BalanceCacheRepository,
    entityName: string, collectionName: string, modelClass: new (...args: any) => Model
  ) {
    super(entityName, collectionName, modelClass);
    // What is being read started before the change that this tells
    balances.addUpdatedEventListenner(() => this.forgetReading());
  }

  /** Fields that change the balance. Writes without them do not affect it. */
  protected abstract readonly balanceFields: string[];
  protected abstract getBalanceEffect(model: Model): BalanceEffect;

  /** Which saved sum the document is part of: the balances of its account, from its month on. */
  protected getCacheKey(model: Model): string | undefined {
    const { accountId, date } = this.getBalanceEffect(model);
    return accountId ? this.balances.toChangeKey(accountId, date) : undefined;
  }

  protected override async getRelatedKeys(id: string, next: Model | DocumentData | null, merge: boolean): Promise<string[]> {
    const written = next && Object.entries(next).filter(([, value]) => value !== undefined);
    const isDeletion = !next;
    if (merge && !isDeletion && !written!.some(([field]) => this.balanceFields.includes(field))) return [];

    return this.findAffectedMonths(id, next, written, merge);
  }

  /**
   * Changes a document from the version the server has, writing only the fields that became
   * different. Offline, from the one of this device.
   * @param change returning the same object means no change; what it throws rejects the promise
   * and nothing is written.
   */
  protected async change(id: string, change: (current: Model | undefined) => Model): Promise<WriteState> {
    const before = await this.loadById(id).catch(() => undefined);
    const { next, fields } = this.applyChange(id, before, change);
    if (!fields) return "synced";
    const writes = before ? await this.prepareWrites(id, fields, true) : [{ data: await this.toFirestore(fields), merge: true }];
    return this.writeMerge(id, writes, new Set(before && this.isSameEffect(before, next) ? [] : this.toKeys(before, next)));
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

  protected override onRelatedChange(keys: Set<string>): void {
    this.balances.notifyChanges([...keys]);
  }

  private async findAffectedMonths(
    id: string, next: Model | DocumentData | null, written: [string, unknown][] | null, merge: boolean
  ): Promise<string[]> {
    const before = await this.findPrevious(id);
    if ((before as { encrypted?: unknown } | undefined)?.encrypted) this.discardAll();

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

  /** The version on this device. Without it, as for one of a restored backup, the old month is not known. */
  private async findPrevious(id: string): Promise<Model | undefined> {
    const local = await this.readStored(id);
    if (!local && !this.createdIds.has(id) && !this.hasAllLocally()) this.discardAll();
    return local?.model;
  }

  /** The month or account an entry leaves is not known, so any balance may be wrong. Once for many at a time. */
  private discardAll(): void {
    if (this.discarding) return;
    // Offline it only ends when the connection is back, and it is already in the queue
    this.discarding = this.balances.deleteAll()
      .catch((error) => console.error("Could not discard the monthly balances", error))
      .finally(() => { this.discarding = undefined; });
  }

  private toKeys(...models: (Model | null | undefined)[]): string[] {
    const keys = models.flatMap((model) => (model && this.getCacheKey(model)) || []);
    return [...new Set(keys)];
  }

  protected override addRelatedWrites(batch: WriteBatch, keys: Set<string>): void {
    this.balances.addInvalidation(batch, keys);
  }

  public override async deleteAll(): Promise<void> {
    await super.deleteAll();
    await this.balances.deleteAll();
  }

  private isSameEffect(before: Model, after: Model): boolean {
    const toText = (model: Model) => {
      const { accountId, date, value, paid } = this.getBalanceEffect(model);
      return JSON.stringify([this.getCacheKey(model), accountId, Number(date), value, Boolean(paid), Boolean(model._deletedAt)]);
    };
    return toText(before) === toText(after);
  }
}
