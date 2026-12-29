/** Node: docker compose exec -T web node --expose-gc node_modules/.bin/vite-node --config vitest.config.ts src/data/benchmarks/runNode.ts */
import { decryptBatches } from './decryptDocument';
import { createRecorder, type Result } from './measure';
import {
  benchDecrypt, benchKeyDerivation, benchServices, decryptSnapshot, encryptSnapshot, makeDataset, makeSnapshotKey,
} from './scenarios';
import { SIZES, toModel } from './synthetic';

const results: Result[] = [];
const measure = createRecorder((result) => {
  results.push(result);
  console.log(`[Node] ${result.n}\t${result.group}\t${result.name}\t${result.medianMs} ms (${result.minMs}-${result.maxMs}, ${result.runs}x)`);
});
const gc = (globalThis as any).gc as undefined | (() => void);
const heap = () => { gc?.(); gc?.(); return process.memoryUsage().heapUsed / 1024 / 1024; };

await benchKeyDerivation(measure);
for (const n of Object.keys(SIZES).map(Number)) {
  const { reference, encryptor, encrypted } = await makeDataset(n);
  const models = await benchDecrypt(measure, n, encrypted, encryptor);
  const key = await makeSnapshotKey();
  const chunks = await measure(n, 'instantâneo', 'cifrar um blob por mês', 3, () => encryptSnapshot(models, key));
  const revive = ({ id, ...data }: any) => toModel(id, {
    ...data, date: new Date(data.date), _createdAt: new Date(data._createdAt), _updatedAt: new Date(data._updatedAt),
  });
  await measure(n, 'instantâneo', 'decifrar todos os meses', 5, () => decryptSnapshot(chunks, key, revive));
  console.log('[Node] conferência de saldo', n, await benchServices(measure, n, models, reference));
  if (gc) {
    const before = heap();
    const copy = await decryptBatches(encrypted, encryptor, 500);
    console.log(`[Node] memória ${n}: ${(heap() - before).toFixed(1)} MB para ${copy.length} modelos decifrados`);
  }
}
console.log(JSON.stringify(results));
