import Encryptor from '../crypt/Encryptor';
import type { RawDoc } from './synthetic';

/** Worker só decifra; o modelo é montado na thread principal, porque postMessage perde o protótipo. */
const scope = self as unknown as { onmessage: (e: MessageEvent) => void; postMessage: (m: unknown) => void };
let encryptor: Encryptor;

scope.onmessage = async ({ data: message }) => {
  if (message.type === 'init') {
    encryptor = new Encryptor(message.version);
    await encryptor.initWithHash(message.hash);
    scope.postMessage({ type: 'ready' });
    return;
  }
  const docs = message.docs as RawDoc[];
  const result = await Promise.all(docs.map(async ({ id, data }) => ({ id, data: await encryptor.decrypt(data) })));
  scope.postMessage({ type: 'done', id: message.id, docs: result });
};
