const DATABASE_PREFIX = 'semantic-search:';
const VECTORS = 'vectors';
/** Version 1 kept the vectors encrypted: opening it with a newer version discards them. */
const DATABASE_VERSION = 2;
const DELETE_TIMEOUT_MS = 3000;

export interface StoredVector {
  namespace: string;
  id: string;
  hash: string;
  vector: Float32Array;
}

type VectorRecord = StoredVector & { modelId: string };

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
 * The vectors of the search by meaning, only on this device and not encrypted: the person
 * is told so in the settings. Derived data, with one database per user.
 */
export default class SemanticVectorsRepository {
  private database: Promise<IDBDatabase> | null = null;
  /** Changes on close(), so that a write asked before it does not create the database again. */
  private generation = 0;

  constructor(private readonly userId: string) {}

  /** Vectors of one namespace written by the given model. */
  async load(namespace: string, modelId: string): Promise<StoredVector[]> {
    const database = await this.open();
    const range = IDBKeyRange.bound([namespace], [namespace, []]);
    const records: VectorRecord[] = await requestResult(
      database.transaction(VECTORS).objectStore(VECTORS).getAll(range),
    );
    return records.filter((record) => record.modelId === modelId).map(({ modelId: _, ...item }) => item);
  }

  async save(modelId: string, vectors: StoredVector[]): Promise<void> {
    if (!vectors.length) return;
    await this.write((store) => vectors.forEach((item) => store.put({ ...item, modelId })));
  }

  async remove(namespace: string, ids: string[]): Promise<void> {
    if (!ids.length) return;
    await this.write((store) => ids.forEach((id) => store.delete([namespace, id])));
  }

  /** Deletes vectors written by any other model. */
  async pruneOtherModels(modelId: string): Promise<void> {
    await this.write((store) => {
      const request = store.openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        if ((cursor.value as VectorRecord).modelId !== modelId) cursor.delete();
        cursor.continue();
      };
    });
  }

  close(): void {
    this.generation += 1;
    this.database?.then((database) => database.close(), () => undefined);
    this.database = null;
  }

  /** Deletes every vector of this user. */
  async destroy(): Promise<void> {
    this.close();
    if (typeof indexedDB !== 'undefined') await deleteDatabase(DATABASE_PREFIX + this.userId);
  }

  private async write(action: (store: IDBObjectStore) => void): Promise<void> {
    const database = await this.open();
    const transaction = database.transaction(VECTORS, 'readwrite');
    const done = transactionDone(transaction);
    action(transaction.objectStore(VECTORS));
    await done;
  }

  private async open(): Promise<IDBDatabase> {
    const generation = this.generation;
    this.database ??= openDatabase(this.userId, () => this.close()).catch((error) => {
      this.database = null;
      throw error;
    });
    const database = await this.database;
    if (generation !== this.generation) throw new Error('Vector database was closed');
    return database;
  }
}

function openDatabase(userId: string, onDeletedElsewhere: () => void): Promise<IDBDatabase> {
  const request = indexedDB.open(DATABASE_PREFIX + userId, DATABASE_VERSION);
  request.onupgradeneeded = () => {
    const database = request.result;
    if (database.objectStoreNames.contains(VECTORS)) database.deleteObjectStore(VECTORS);
    database.createObjectStore(VECTORS, { keyPath: ['namespace', 'id'] });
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

/** Deletes the vectors of every user of this browser profile, with or without open repositories. */
export async function deleteAllSemanticVectors(): Promise<void> {
  if (typeof indexedDB === 'undefined' || !indexedDB.databases) return;
  const names = (await indexedDB.databases()).map((database) => database.name ?? '');
  await Promise.all(names.filter((name) => name.startsWith(DATABASE_PREFIX)).map(deleteDatabase));
}
