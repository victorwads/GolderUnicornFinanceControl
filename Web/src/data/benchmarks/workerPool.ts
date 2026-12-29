import Encryptor from '../crypt/Encryptor';
import { ENCRYPTION_VERSION, PASSWORD, toModel, type RawDoc } from './synthetic';

const CHUNK = 500;

export class DecryptPool {
  private constructor(private workers: Worker[]) {}

  static async create(size: number) {
    const hash = await Encryptor.createHash(PASSWORD);
    const workers = await Promise.all(Array.from({ length: size }, () => new Promise<Worker>((resolve, reject) => {
      const worker = new Worker(new URL('./decrypt.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = () => resolve(worker);
      worker.onerror = reject;
      worker.postMessage({ type: 'init', hash, version: ENCRYPTION_VERSION });
    })));
    return new DecryptPool(workers);
  }

  async decrypt(docs: RawDoc[]) {
    const chunks: RawDoc[][] = [];
    for (let i = 0; i < docs.length; i += CHUNK) chunks.push(docs.slice(i, i + CHUNK));
    const results: ReturnType<typeof toModel>[][] = new Array(chunks.length);
    let next = 0;

    await Promise.all(this.workers.map((worker) => new Promise<void>((resolve, reject) => {
      const send = () => {
        if (next >= chunks.length) return resolve();
        const id = next++;
        worker.postMessage({ type: 'decrypt', id, docs: chunks[id] });
      };
      worker.onerror = reject;
      worker.onmessage = ({ data }) => {
        results[data.id] = data.docs.map((doc: RawDoc) => toModel(doc.id, doc.data));
        send();
      };
      send();
    })));
    return results.flat();
  }

  close() { this.workers.forEach((worker) => worker.terminate()); }
}
