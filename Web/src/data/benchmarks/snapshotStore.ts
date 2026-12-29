import type { encryptSnapshot } from './scenarios';

type Chunk = Awaited<ReturnType<typeof encryptSnapshot>>[number];
const NAME = 'bench-local-data-snapshot';

const done = <T,>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

/** IndexedDB próprio com um registro cifrado por mês. */
export async function openSnapshotStore() {
  const open = indexedDB.open(NAME, 1);
  open.onupgradeneeded = () => open.result.createObjectStore('months', { keyPath: 'month' });
  const db = await done(open);
  const store = (mode: IDBTransactionMode) => db.transaction('months', mode).objectStore('months');
  return {
    save: (chunks: Chunk[]) => new Promise<void>((resolve, reject) => {
      const months = store('readwrite');
      months.clear();
      chunks.forEach((chunk) => months.put(chunk));
      months.transaction.oncomplete = () => resolve();
      months.transaction.onerror = () => reject(months.transaction.error);
    }),
    all: () => done(store('readonly').getAll() as IDBRequest<Chunk[]>),
    month: (month: string) => done(store('readonly').get(month) as IDBRequest<Chunk>),
    destroy: async () => { db.close(); await done(indexedDB.deleteDatabase(NAME)); },
  };
}
