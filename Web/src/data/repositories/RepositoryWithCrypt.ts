import {
  deleteField, doc, DocumentData, DocumentReference, FieldValue, getDoc, getDocFromCache,
  limit, or, orderBy, query, Query, runTransaction, serverTimestamp, Timestamp, where,
} from "firebase/firestore";

import { DocumentModel } from "@models";
import { ProjectStorage } from '@utils/ProjectStorage';

import Encryptor from "../crypt/Encryptor";
import BaseRepository, { DocumentWrite } from "./BaseRepository";
import { addResourceUse } from "./ResourcesUseRepositoryShared";

/** Documents re-encrypted per transaction. */
const REENCRYPT_CHUNK = 100;

export default abstract class RepositoryWithCrypt<Model extends DocumentModel> extends BaseRepository<Model> {

  private encryptor?: Encryptor = undefined;

  public config(encryptor: Encryptor) {
    this.encryptor = encryptor;
  }

  private encryptionDisabled(): boolean {
    return window.isDevelopment && ProjectStorage.get('disableEncryption') === 'true';
  }

  /**
   * Firestore cannot filter these documents: strings use a random IV and booleans
   * random noise, so equal values are stored differently. Everything is read from the
   * local cache and matchesFilter() runs on the decrypted models.
   */
  protected override async createQuery(_fields: Partial<Model>): Promise<Query<Model, DocumentData>> {
    return this.ref;
  }

  protected override matchesFilter(item: Model, filter: Partial<Model>): boolean {
    const comparable = (value: unknown) => value instanceof Date ? value.getTime() : value;
    return Object.entries(filter).every(([key, expected]) => {
      const actual = comparable(item[key as keyof Model]);
      return Array.isArray(expected)
        ? expected.some(value => comparable(value) === actual)
        : comparable(expected) === actual;
    });
  }

  /**
   * `_updatedAt` is the time of the server. Older documents may have the encrypted time of the
   * device that wrote them, and Firestore ranges only match values of the same type.
   */
  protected override async createUpdatedSinceQuery(since: Timestamp): Promise<Query<any, DocumentData>> {
    return query(this.ref, or(where("_updatedAt", ">", since), where("_updatedAt", ">", await this.encryptDate(since))));
  }

  /** Only under the current key: a number under another one may be any date. */
  private async encryptDate(time: Timestamp): Promise<number> {
    if (!this.encryptor) throw new Error('Encryptor not initialized');
    return (await this.encryptor.encrypt<{ date: any }>({ date: time.toDate() })).date;
  }

  protected override async createNewestQueries(limitDate: Timestamp): Promise<Query<any, DocumentData>[]> {
    const number = await this.encryptDate(limitDate);
    return [...await super.createNewestQueries(limitDate), query(this.ref, where("_updatedAt", "<=", number), orderBy("_updatedAt", "desc"), limit(1))];
  }

  protected override async readUpdatedAt(data: DocumentData): Promise<Timestamp | null> {
    if (typeof data._updatedAt !== "number" || !this.encryptor) return super.readUpdatedAt(data);
    const date: unknown = (await this.encryptor.decrypt({ date: data._updatedAt, encrypted: data.encrypted })).date;
    return date instanceof Date && !Number.isNaN(date.getTime()) ? Timestamp.fromDate(date) : null;
  }

  protected override async fromFirestore(id: string, data: DocumentData): Promise<Model> {
    if (!this.encryptor) throw new Error('Encryptor not initialized');

    // When something cannot be decrypted, the result keeps the `encrypted` mark
    const content = data && data.encrypted ? await this.encryptor.decrypt(data) : data;
    const model = await super.fromFirestore(id, content);

    if (!this.encryptionDisabled() && !content?.encrypted && !this.isCurrentFormat(data ?? {})) {
      this.encryptQueeue.set(id, model);
    }
    return model;
  }

  protected override async toFirestore(model: Model | DocumentData): Promise<DocumentData> {
    if (!this.encryptor) throw new Error('Encryptor not initialized');

    const data = await super.toFirestore(model);
    if (data.encrypted) {
      // Saving it would encrypt the ciphertext again and lose the original
      throw new Error(`${this.entityName} ${model.id ?? ''} could not be decrypted and cannot be saved`);
    }
    if (this.encryptionDisabled()) {
      return data;
    }
    return await this.encryptor.encrypt(data);
  }

  protected override postQueryProcess(items: Model[]): void {
    super.postQueryProcess(items);
    this.proccessEncryptionQueue().catch((error) =>
      console.error(`Error encrypting ${this.collectionName}: `, error)
    );
  }

  private encryptQueeue: Map<string, Model> = new Map();
  private encryptingQueue = false;

  /**
   * Stores under the current key the documents that are in plain text or under an older one.
   * In a transaction, from what the server has at that moment: writing what was read before
   * could undo an edit made meanwhile, here or on another device. Needs a connection.
   */
  public async reencrypt(ids: string[], onProgress?: (done: number) => void): Promise<void> {
    for (let start = 0; start < ids.length; start += REENCRYPT_CHUNK) {
      const chunk = ids.slice(start, start + REENCRYPT_CHUNK);
      const writes = await runTransaction(this.db, async (transaction) => {
        const snaps = await Promise.all(chunk.map((id) => transaction.get(doc(this.ref, id))));
        let count = 0;
        for (const snap of snaps) {
          const data = snap.data();
          if (!data || this.isCurrentFormat(data)) continue;
          const upgraded = await this.toCurrentFormat(data);
          if (!upgraded) continue;
          // The date is what makes the other devices read it again
          transaction.set(snap.ref, { ...upgraded, _updatedAt: serverTimestamp() });
          count++;
        }
        return count;
      });
      addResourceUse({ db: { remote: { docReads: chunk.length, writes } } });
      onProgress?.(start + chunk.length);
    }
  }

  /** The screens may build a new model for an existing id, without the mark of what was not decrypted. */
  public override async set(model: Model | DocumentData, merge: boolean = false): Promise<DocumentReference<Model>> {
    const stored = !merge && model.id ? this.getStored(model.id) ?? (await this.readStored(model.id))?.model : undefined;
    if ((stored as { encrypted?: unknown } | undefined)?.encrypted) {
      throw new Error(`${this.entityName} ${model.id} could not be decrypted and was not changed`);
    }
    return super.set(model, merge);
  }

  /** Runs after each read, on what was queued by fromFirestore(). */
  private async proccessEncryptionQueue() {
    if (this.encryptingQueue || this.encryptQueeue.size === 0 || navigator.onLine === false) return;
    this.encryptingQueue = true;

    const taken = [...this.encryptQueeue].slice(0, REENCRYPT_CHUNK);
    taken.forEach(([id]) => this.encryptQueeue.delete(id));
    try {
      await this.reencrypt(taken.map(([id]) => id));
    } catch (error) {
      // Kept for the next read
      for (const [id, model] of taken) {
        if (!this.encryptQueeue.has(id)) this.encryptQueeue.set(id, model);
      }
      throw error;
    } finally {
      this.encryptingQueue = false;
    }

    if (this.encryptQueeue.size > 0) await this.proccessEncryptionQueue();
  }

  /** Whether the document is stored the way this repository writes now. */
  private isCurrentFormat(data: DocumentData): boolean {
    return this.encryptionDisabled() ? !data.encrypted : data.encrypted === this.encryptor?.currentVersion;
  }

  /** The whole document under the current key. Null when it cannot be decrypted. */
  private async toCurrentFormat(data: DocumentData): Promise<DocumentData | null> {
    if (!this.encryptor) throw new Error('Encryptor not initialized');
    const plain = data.encrypted ? await this.encryptor.decrypt(data) : { ...data };
    if (plain.encrypted) return null;
    delete plain.encrypted;
    const content = toDates(plain);
    return this.encryptionDisabled() ? content : this.encryptor.encrypt(content);
  }

  /**
   * A merge leaves the other fields as they are but replaces the mark that tells their key,
   * so it can only go over a document in the current format. Otherwise the whole document is
   * rewritten first, in the same batch.
   */
  protected override async prepareWrites(id: string, model: Model | DocumentData, merge: boolean): Promise<DocumentWrite[]> {
    const writes = await super.prepareWrites(id, model, merge);
    if (!merge) return writes;
    if (!this.encryptionDisabled()) refuseValueTransforms({ ...writes[0].data, _updatedAt: null }, this.entityName);

    const { data, known } = await this.readRaw(id);
    if (!known) throw new Error(`${this.entityName} ${id} is not on this device: connect to the internet to change it`);
    if (!data || this.isCurrentFormat(data)) return writes;

    // Rare and rewrites everything, so it starts from the newest version when possible
    const newest = navigator.onLine === false ? data : (await getDoc(doc(this.ref, id)).catch(() => null))?.data() ?? data;
    return [...await this.prepareUpgrade(id, newest), ...writes];
  }

  /** What has to be written before a merge over the document, in the same commit. */
  protected async prepareUpgrade(id: string, data: DocumentData): Promise<DocumentWrite[]> {
    if (this.isCurrentFormat(data)) return [];
    const upgraded = await this.toCurrentFormat(data);
    if (!upgraded) throw new Error(`${this.entityName} ${id} could not be decrypted and was not changed`);
    return [{ data: upgraded, merge: false }];
  }

  /** The stored document, pending writes included. `known` is false when it cannot be told if it exists. */
  private async readRaw(id: string): Promise<{ data?: DocumentData; known: boolean }> {
    const ref = doc(this.ref, id);
    const local = await getDocFromCache(ref).catch(() => null);
    if (local?.exists()) return { data: local.data(), known: true };
    if (navigator.onLine === false) return { known: local !== null };
    const remote = await getDoc(ref).catch(() => null);
    return { data: remote?.data(), known: remote !== null };
  }
}

/** Firestore dates become Dates, which are encrypted; Timestamps are not. */
function toDates(value: any): any {
  if (value instanceof Timestamp) return value.toDate();
  if (Array.isArray(value)) return value.map(toDates);
  if (value?.constructor === Object)
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, toDates(item)]));
  return value;
}

/** The server would add or join plain values with encrypted ones. Removing a field is fine. */
function refuseValueTransforms(value: any, entityName: string): void {
  if (value instanceof FieldValue) {
    if (!value.isEqual(deleteField())) throw new Error(`${entityName} is encrypted: increment and array operations are not possible`);
  } else if (Array.isArray(value)) {
    value.forEach((item) => refuseValueTransforms(item, entityName));
  } else if (value?.constructor === Object) {
    Object.values(value).forEach((item) => refuseValueTransforms(item, entityName));
  }
}
