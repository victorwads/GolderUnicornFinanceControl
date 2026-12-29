import { Timestamp } from 'firebase/firestore';
import type Encryptor from '../crypt/Encryptor';
import type { RawDoc } from './synthetic';
import { toModel } from './synthetic';

/** Reproduz RepositoryWithCrypt.fromFirestore + BaseRepository.fromFirestore, sem importar os repositórios. */
export async function decryptDocument({ id, data }: RawDoc, encryptor: Encryptor) {
  return toModel(id, replaceTimestamps(await encryptor.decrypt(data)));
}

function replaceTimestamps(obj: any): any {
  if (Array.isArray(obj)) return obj.map(replaceTimestamps);
  if (obj && typeof obj === 'object') {
    if (obj instanceof Timestamp) return obj.toDate();
    if (obj.constructor === Object) {
      for (const key in obj) obj[key] = replaceTimestamps(obj[key]);
    }
  }
  return obj;
}

/** Caminho atual de BaseRepository.getAll: um await por documento. */
export async function decryptSerial(docs: RawDoc[], encryptor: Encryptor) {
  const items = [];
  for (const doc of docs) items.push(await decryptDocument(doc, encryptor));
  return items;
}

/** Mesma ordem serial, separando a cifra da montagem dos modelos. */
export async function decryptOnly(docs: RawDoc[], encryptor: Encryptor): Promise<RawDoc[]> {
  const result = [];
  for (const { id, data } of docs) result.push({ id, data: await encryptor.decrypt(data) });
  return result;
}

export const buildModels = (docs: RawDoc[]) => docs.map(({ id, data }) => toModel(id, replaceTimestamps(data)));

export async function decryptBatches(docs: RawDoc[], encryptor: Encryptor, size: number) {
  const items = [];
  for (let i = 0; i < docs.length; i += size) {
    items.push(...await Promise.all(docs.slice(i, i + size).map((doc) => decryptDocument(doc, encryptor))));
  }
  return items;
}
