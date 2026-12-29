import { deleteApp, initializeApp } from 'firebase/app';
import {
  CACHE_SIZE_UNLIMITED, clearIndexedDbPersistence, collection, disableNetwork, enablePersistentCacheIndexAutoCreation,
  doc as docRef, getDocFromCache, getDocsFromCache, getPersistentCacheIndexManager, initializeFirestore, limit, loadBundle, onSnapshot, or, orderBy,
  persistentLocalCache, persistentMultipleTabManager, query, terminate, where,
} from 'firebase/firestore';
import type { RawDoc } from './synthetic';

const PROJECT = 'demo-local-data-benchmark';
const PATH = 'Users/bench/AccountsRegistries';
export const BALANCE_PATH = 'Users/bench/BalanceSnapshots';
const BUNDLE_SIZE = 2500;

/**
 * Firestore separado do app: outro nome, outro projeto (logo, outro IndexedDB) e rede desligada.
 * loadBundle grava como se o servidor tivesse respondido, sem escritas pendentes que distorceriam a leitura.
 */
export async function openBenchFirestore(name: string, autoIndex = false) {
  const app = initializeApp({ apiKey: 'bench', projectId: PROJECT, appId: 'bench' }, name);
  const db = initializeFirestore(app, {
    localCache: persistentLocalCache({ cacheSizeBytes: CACHE_SIZE_UNLIMITED, tabManager: persistentMultipleTabManager() }),
  });
  await disableNetwork(db);
  if (autoIndex) enablePersistentCacheIndexAutoCreation(getPersistentCacheIndexManager(db)!);
  const ref = collection(db, PATH);

  return {
    seed: async (docs: RawDoc[], path = PATH) => {
      for (let i = 0; i < docs.length; i += BUNDLE_SIZE) {
        await loadBundle(db, makeBundle(`${path}-${i}`, path, docs.slice(i, i + BUNDLE_SIZE)));
      }
    },
    all: async () => (await getDocsFromCache(ref)).docs.map((snap): RawDoc => ({ id: snap.id, data: snap.data() })),
    lastUpdated: async () => (await getDocsFromCache(query(ref, orderBy('_updatedAt', 'desc'), limit(1)))).docs[0]?.data()._updatedAt,
    updatedAfter: async (value: unknown) => (await getDocsFromCache(query(ref, where('_updatedAt', '>', value)))).size,
    /** Consulta de sincronização atual: `_updatedAt` pode ser Timestamp ou número cifrado. */
    delta: async (since: Date, encrypted: unknown) =>
      (await getDocsFromCache(query(ref, or(where('_updatedAt', '>', since), where('_updatedAt', '>', encrypted))))).size,
    balances: (ids: string[]) => Promise.all(ids.map(async (id): Promise<RawDoc> =>
      ({ id, data: (await getDocFromCache(docRef(db, BALANCE_PATH, id))).data()! }))),
    period: async (start: unknown, end: unknown) =>
      (await getDocsFromCache(query(ref, where('date', '>=', start), where('date', '<=', end))))
        .docs.map((snap): RawDoc => ({ id: snap.id, data: snap.data() })),
    /** Resolve quando o ouvinte da coleção inteira entrega o primeiro lote; devolve o cancelamento. */
    listen: (onDocs: (docs: RawDoc[]) => void) => new Promise<() => void>((resolve, reject) => {
      const stop = onSnapshot(ref, (snapshot) => {
        onDocs(snapshot.docChanges().map(({ doc }) => ({ id: doc.id, data: doc.data() })));
        resolve(() => stop());
      }, reject);
    }),
    close: async () => { await terminate(db); await deleteApp(app); },
    destroy: async () => { await terminate(db); await clearIndexedDbPersistence(db); await deleteApp(app); },
  };
}

function makeBundle(id: string, path: string, docs: RawDoc[]): ArrayBuffer {
  const encoder = new TextEncoder();
  const time = new Date().toISOString();
  const element = (value: unknown) => {
    const json = JSON.stringify(value);
    return `${encoder.encode(json).length}${json}`;
  };
  const body = docs.map((doc) => {
    const name = `projects/${PROJECT}/databases/(default)/documents/${path}/${doc.id}`;
    return element({ documentMetadata: { name, readTime: time, exists: true, queries: [] } })
      + element({ document: { name, fields: toFields(doc.data), createTime: time, updateTime: time } });
  }).join('');
  const totalBytes = encoder.encode(body).length;
  const metadata = element({ metadata: { id, createTime: time, version: 1, totalDocuments: docs.length, totalBytes } });
  return encoder.encode(metadata + body).buffer as ArrayBuffer;
}

const toFields = (data: Record<string, any>) =>
  Object.fromEntries(Object.entries(data).map(([key, value]) => [key, toValue(value)]));

function toValue(value: any): object {
  if (Array.isArray(value)) return { arrayValue: { values: value.map(toValue) } };
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'number') return { integerValue: String(value) };
  if (value && typeof value === 'object') return { mapValue: { fields: toFields(value) } };
  throw new Error(`Tipo inesperado no documento sintético: ${typeof value}`);
}