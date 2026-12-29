import type { StoredVector, VectorStore } from '../models/types';

const DATABASE_PREFIX = 'semantic-search:';
const VECTORS = 'vectors';
const DATABASE_VERSION = 1;
const DELETE_TIMEOUT_MS = 3000;

interface EncryptedRecord {
  namespace: string;
  id: string;
  modelId: string;
  iv: Uint8Array;
  payload: ArrayBuffer;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB transaction aborted'));
  });
}

/**
 * Encrypts vectors with AES-GCM. The key is derived from the user's encryption
 * secret, so the vectors are as protected as the documents they came from.
 */
export class VectorCipher {
  private constructor(private readonly key: CryptoKey, private readonly userId: string) {}

  static async create(secret: ArrayBuffer, userId: string): Promise<VectorCipher> {
    const encoder = new TextEncoder();
    const base = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: encoder.encode(userId), info: encoder.encode('semantic-search/vectors/v1') },
      base,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
    return new VectorCipher(key, userId);
  }

  /** The content hash is encrypted too: short financial texts could be guessed from it. */
  async encrypt(modelId: string, item: StoredVector): Promise<EncryptedRecord> {
    const hash = new TextEncoder().encode(item.hash);
    const vector = new Uint8Array(item.vector.buffer, item.vector.byteOffset, item.vector.byteLength);
    const plain = new Uint8Array(1 + hash.length + vector.length);
    plain[0] = hash.length;
    plain.set(hash, 1);
    plain.set(vector, 1 + hash.length);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const payload = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: this.context(modelId, item.namespace, item.id) }, this.key, plain,
    );
    return { namespace: item.namespace, id: item.id, modelId, iv, payload };
  }

  /** Returns null for records written with another key or altered on disk. */
  async decrypt(record: EncryptedRecord): Promise<StoredVector | null> {
    try {
      const plain = await crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: record.iv as BufferSource,
          additionalData: this.context(record.modelId, record.namespace, record.id),
        },
        this.key,
        record.payload,
      );
      const hashLength = new Uint8Array(plain, 0, 1)[0];
      return {
        namespace: record.namespace,
        id: record.id,
        hash: new TextDecoder().decode(new Uint8Array(plain, 1, hashLength)),
        vector: new Float32Array(plain.slice(1 + hashLength)),
      };
    } catch {
      return null;
    }
  }

  private context(modelId: string, namespace: string, id: string): Uint8Array<ArrayBuffer> {
    return new TextEncoder().encode(JSON.stringify([this.userId, modelId, namespace, id]));
  }
}

/** One database per user. Only ids, namespaces and the model id are readable without the key. */
export class IndexedDbVectorStore implements VectorStore {
  private closed = false;
  private readonly cipher: Promise<VectorCipher>;
  private database: Promise<IDBDatabase> | null = null;

  constructor(private readonly userId: string, secret: ArrayBuffer) {
    this.cipher = VectorCipher.create(secret, userId);
    this.cipher.catch(() => undefined);
  }

  async load(namespace: string, modelId: string): Promise<StoredVector[]> {
    const database = await this.open();
    const range = IDBKeyRange.bound([namespace], [namespace, []]);
    const records: EncryptedRecord[] = await requestResult(
      database.transaction(VECTORS).objectStore(VECTORS).getAll(range),
    );
    const cipher = await this.cipher;
    const own = records.filter((record) => record.modelId === modelId);
    const vectors = await Promise.all(own.map((record) => cipher.decrypt(record)));
    // Written before the encryption password changed: nothing can read them again.
    await this.remove(namespace, own.filter((_, index) => !vectors[index]).map(({ id }) => id));
    return vectors.filter((vector) => vector !== null);
  }

  async save(modelId: string, vectors: StoredVector[]): Promise<void> {
    if (!vectors.length) return;
    const cipher = await this.cipher;
    const records = await Promise.all(vectors.map((vector) => cipher.encrypt(modelId, vector)));
    await this.write((store) => records.forEach((record) => store.put(record)));
  }

  async remove(namespace: string, ids: string[]): Promise<void> {
    if (!ids.length) return;
    await this.write((store) => ids.forEach((id) => store.delete([namespace, id])));
  }

  async pruneOtherModels(modelId: string): Promise<void> {
    await this.write((store) => {
      const request = store.openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        if ((cursor.value as EncryptedRecord).modelId !== modelId) cursor.delete();
        cursor.continue();
      };
    });
  }

  close(): void {
    this.closed = true;
    this.database?.then((database) => database.close(), () => undefined);
  }

  async destroy(): Promise<void> {
    this.close();
    await deleteSemanticSearchData(this.userId);
  }

  private async write(action: (store: IDBObjectStore) => void): Promise<void> {
    const database = await this.open();
    const transaction = database.transaction(VECTORS, 'readwrite');
    const done = transactionDone(transaction);
    action(transaction.objectStore(VECTORS));
    await done;
  }

  private async open(): Promise<IDBDatabase> {
    if (this.closed) throw new Error('Vector store is closed');
    this.database ??= openDatabase(this.userId, () => this.close()).catch((error) => {
      this.database = null;
      throw error;
    });
    const database = await this.database;
    if (this.closed) throw new Error('Vector store is closed');
    return database;
  }
}

function openDatabase(userId: string, onDeletedElsewhere: () => void): Promise<IDBDatabase> {
  const request = indexedDB.open(DATABASE_PREFIX + userId, DATABASE_VERSION);
  request.onupgradeneeded = () => {
    request.result.createObjectStore(VECTORS, { keyPath: ['namespace', 'id'] });
  };
  return requestResult(request).then((database) => {
    // Another tab logged out: let go of the database, otherwise its deletion stays blocked.
    database.onversionchange = () => {
      database.close();
      onDeletedElsewhere();
    };
    return database;
  });
}

function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Vector database deletion is blocked by another tab')), DELETE_TIMEOUT_MS);
    const settle = (finish: () => void) => () => {
      clearTimeout(timeout);
      finish();
    };
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = settle(resolve);
    request.onerror = settle(() => reject(request.error));
  });
}

/** Deletes the vectors of every user of this browser profile. Works without the encryption key. */
export async function deleteAllSemanticSearchData(): Promise<void> {
  if (typeof indexedDB === 'undefined' || !indexedDB.databases) return;
  const names = (await indexedDB.databases()).map((database) => database.name ?? '');
  await Promise.all(names.filter((name) => name.startsWith(DATABASE_PREFIX)).map(deleteDatabase));
}

/** Deletes the stored vectors of one user. Works without the encryption key. */
export async function deleteSemanticSearchData(userId: string): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  await deleteDatabase(DATABASE_PREFIX + userId);
}

/** Used when there is no encryption key: nothing derived from user data reaches the disk. */
export class MemoryVectorStore implements VectorStore {
  private readonly records = new Map<string, StoredVector & { modelId: string }>();
  private closed = false;

  async load(namespace: string, modelId: string): Promise<StoredVector[]> {
    return [...this.records.values()].filter((item) => item.namespace === namespace && item.modelId === modelId);
  }

  async save(modelId: string, vectors: StoredVector[]): Promise<void> {
    if (this.closed) throw new Error('Vector store is closed');
    for (const item of vectors) this.records.set(JSON.stringify([item.namespace, item.id]), { ...item, modelId });
  }

  async remove(namespace: string, ids: string[]): Promise<void> {
    for (const id of ids) this.records.delete(JSON.stringify([namespace, id]));
  }

  async pruneOtherModels(modelId: string): Promise<void> {
    for (const [key, item] of this.records) if (item.modelId !== modelId) this.records.delete(key);
  }

  async destroy(): Promise<void> {
    this.close();
  }

  close(): void {
    this.closed = true;
    this.records.clear();
  }
}
