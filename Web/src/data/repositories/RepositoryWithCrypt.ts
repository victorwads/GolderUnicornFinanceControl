import {
  doc, DocumentData,
  or, query, Query, where,
  writeBatch,
} from "firebase/firestore";

import { DocumentModel } from "@models";
import { ProjectStorage } from '@utils/ProjectStorage';

import Encryptor from "../crypt/Encryptor";
import BaseRepository, { MAX_BATCH_WRITES } from "./BaseRepository";
import { addResourceUse } from "./ResourcesUseRepositoryShared";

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
   * `_updatedAt` exists in two forms: set() stores a Timestamp, while saveAll() and
   * delete() store the encrypted number. Firestore ranges only match values of the same
   * type, so both are needed. Date encryption is deterministic and keeps the order.
   */
  protected override async createUpdatedSinceQuery(since: Date): Promise<Query<any, DocumentData>> {
    if (!this.encryptor) throw new Error('Encryptor not initialized');
    const { _updatedAt } = await this.encryptor.encrypt<{ _updatedAt: any }>({ _updatedAt: since });
    return query(this.ref, or(
      where("_updatedAt", ">", since),
      where("_updatedAt", ">", _updatedAt),
    ));
  }

  protected override async fromFirestore(id: string, data: DocumentData): Promise<Model> {
    if (!this.encryptor) throw new Error('Encryptor not initialized');

    if (data && data.encrypted) {
      // When something cannot be decrypted, the result keeps the `encrypted` mark
      const newData = await this.encryptor.decrypt(data);
      return await super.fromFirestore(id, newData);
    }
    const model = await super.fromFirestore(id, data);

    if (!this.encryptionDisabled()) {
      this.encryptQueeue.set(id, model);
    }
    return model;
  }

  protected override async toFirestore(model: Model): Promise<DocumentData> {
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

  /** Encrypts the documents that were read in plain text. */
  private async proccessEncryptionQueue() {
    if (this.encryptingQueue || this.encryptQueeue.size === 0) return;
    this.encryptingQueue = true;

    const taken = [...this.encryptQueeue].slice(0, MAX_BATCH_WRITES);
    try {
      const batch = writeBatch(this.db);
      let writes = 0;
      for (const [id] of taken) {
        this.encryptQueeue.delete(id);
        // Uses what is in memory now: the document may have been edited or removed since
        const model = this.getStored(id);
        if (!model) continue;
        batch.set(doc(this.ref, id), await this.toFirestore(model));
        writes++;
      }
      if (writes === 0) return;

      await batch.commit();
      addResourceUse({
        db: { remote: { writes } }
      });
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
}
