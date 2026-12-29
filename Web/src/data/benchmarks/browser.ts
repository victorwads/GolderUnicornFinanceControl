import type { AccountsRegistry } from '@models';
import { decryptBatches, decryptDocument, decryptOnly, decryptSerial } from './decryptDocument';
import { BALANCE_PATH, openBenchFirestore } from './firestoreCache';
import { createRecorder, type Result } from './measure';
import { benchRender } from './render';
import {
  benchDecrypt, benchKeyDerivation, benchServices, decryptSnapshot, encryptSnapshot, makeDataset, makeServices, makeSnapshotKey,
} from './scenarios';
import { openSnapshotStore } from './snapshotStore';
import { encryptAll, SIZES, toModel } from './synthetic';
import { DecryptPool } from './workerPool';

/** Página isolada: nada aqui importa os repositórios nem o Firebase do app. */
const state = {
  results: [] as Result[], checks: [] as unknown[], status: 'parado', error: '',
};
const output = document.getElementById('output')!;
const measure = createRecorder((result) => {
  state.results.push(result);
  output.textContent += `${result.n}\t${result.group}\t${result.name}\t${result.medianMs} ms\tbloqueio ${result.maxBlockMs} ms\n`;
}, true);

const revive = ({ id, ...data }: any) => toModel(id, {
  ...data, date: new Date(data.date), _createdAt: new Date(data._createdAt), _updatedAt: new Date(data._updatedAt),
});
const checksum = (models: AccountsRegistry[]) =>
  models.length + ':' + Math.round(models.reduce((sum, { value, date }) => sum + value + date.getTime() % 97, 0) * 100);

async function run(n: number) {
  state.status = `rodando ${n}`;
  try {
    const { reference, encryptor, encrypted } = await makeDataset(n);
    if (n === 1000) await benchKeyDerivation(measure);
    const runs = n > 10000 ? 3 : 5;

    const models = await benchDecrypt(measure, n, encrypted, encryptor);
    for (const size of [1, 4]) {
      const pool = await measure(n, 'decifrar', `iniciar ${size} worker(s)`, 1, () => DecryptPool.create(size));
      await pool.decrypt(encrypted.slice(0, 500));
      const decoded = await measure(n, 'decifrar', `${size} worker(s)`, runs, () => pool.decrypt(encrypted));
      state.checks.push({ n, check: `worker ${size} = serial`, ok: checksum(decoded) === checksum(models) });
      pool.close();
    }

    const key = await makeSnapshotKey();
    const store = await openSnapshotStore();
    await measure(n, 'instantâneo', 'cifrar e gravar um blob por mês', 3, async () => store.save(await encryptSnapshot(models, key)));
    const restored = await measure(n, 'instantâneo', 'ler e decifrar tudo', runs, async () => decryptSnapshot(await store.all(), key, revive));
    state.checks.push({ n, check: 'instantâneo = serial', ok: checksum(restored) === checksum(models) });
    const now = new Date();
    const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    await measure(n, 'instantâneo', 'ler e decifrar um mês', runs, async () => decryptSnapshot([await store.month(month)], key, revive));
    await store.destroy();

    // Saldos do BalanceCachePlan: um documento por conta e mês, com o total em texto cifrado.
    const balanceId = (accountId: string, date: Date) => `${accountId}_${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
    const balanceDocs = await encryptAll(reference.accounts.flatMap(({ id }) => Array.from({ length: SIZES[n].months }, (_, i) => ({
      id: balanceId(id, new Date(now.getFullYear(), now.getMonth() - i, 1)), data: { total: '123456789', settings: '1-start', version: '1' },
    }))), encryptor);
    const previousMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);

    for (const autoIndex of [false, true]) {
      const label = autoIndex ? 'com índice automático' : 'sem índice (atual)';
      const name = `bench-${n}-${autoIndex}-${Date.now()}`;
      let cache = await openBenchFirestore(name, autoIndex);
      await measure(n, 'cache Firestore', `semear via bundle, ${label}`, 1, () => cache.seed(encrypted));
      await cache.seed(balanceDocs, BALANCE_PATH);
      // Reabre para medir como em uma recarga, sem o que ficou em memória.
      await cache.close();
      cache = await openBenchFirestore(name, autoIndex);
      const last = await measure(n, 'cache Firestore', `último _updatedAt, ${label}`, autoIndex ? 5 : 3, () => cache.lastUpdated());
      await measure(n, 'cache Firestore', `_updatedAt maior que o cursor, ${label}`, 3, () => cache.updatedAfter(last));
      const start = (await encryptor.encrypt({ d: new Date(now.getFullYear(), now.getMonth(), 1) })).d;
      const end = (await encryptor.encrypt({ d: now })).d;
      const monthDocs = await measure(n, 'cache Firestore', `só o mês atual por date, ${label}`, 5, () => cache.period(start, end));
      await measure(n, 'recarga', `proposta: 8 saldos salvos + mês atual, ${label}`, 5, async () => {
        const [balances, docs] = await Promise.all([
          cache.balances(reference.accounts.map(({ id }) => balanceId(id, previousMonth))), cache.period(start, end),
        ]);
        await decryptOnly(balances, encryptor);
        return (await decryptBatches(docs, encryptor, 500)).reduce((sum, { value, paid }) => sum + (paid ? value : 0), 0);
      });
      state.checks.push({
        n, check: `mês por faixa cifrada, ${label}`, docs: monthDocs.length,
        ok: monthDocs.length === models.filter(({ date }) => date >= new Date(now.getFullYear(), now.getMonth(), 1) && date <= now).length,
      });
      if (!autoIndex) {
        const docs = await measure(n, 'cache Firestore', 'ler a coleção inteira (atual)', 3, () => cache.all());
        state.checks.push({ n, check: 'cache completo', ok: docs.length === n });
        const since = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        const encryptedSince = (await encryptor.encrypt({ since })).since;
        await measure(n, 'recarga', 'antes: cursor + delta + leitura + serial', 3, async () => {
          await cache.updatedAfter(await cache.lastUpdated());
          return decryptSerial(await cache.all(), encryptor);
        });
        await measure(n, 'recarga', 'agora: delta de 7 dias + leitura + lotes de 500', 3, async () => {
          await cache.delta(since, encryptedSince);
          return decryptBatches(await cache.all(), encryptor, 500);
        });
        await measure(n, 'recarga', 'agora: onSnapshot da coleção, relê e decifra de novo', 1, async () => {
          let work: Promise<unknown> = Promise.resolve();
          const stop = await cache.listen((items) => { work = Promise.all(items.map((doc) => decryptDocument(doc, encryptor))); });
          await work;
          stop();
        });
      }
      await cache.destroy();
    }

    await benchRender(measure, n, makeServices(models, reference).agora, reference);
    state.checks.push({ n, check: 'saldo', ...await benchServices(measure, n, models, reference) });
    state.status = `pronto ${n}`;
  } catch (error) {
    state.error = String((error as Error)?.stack ?? error);
    state.status = 'erro';
  }
}

/** Retém uma estrutura por vez para o DevTools (CDP) medir o heap depois de forçar a coleta. */
let held: unknown;
let release: (() => Promise<void>) | undefined;
async function hold(kind: 'nada' | 'modelos' | 'listener' | 'modelos+listener', n = 0) {
  held = undefined;
  await release?.();
  release = undefined;
  if (kind === 'nada') return 'solto';
  const { encryptor, encrypted } = await makeDataset(n);
  const cache = await openBenchFirestore(`bench-mem-${kind}-${n}-${Date.now()}`);
  await cache.seed(encrypted);
  encrypted.length = 0;
  const models: Record<string, AccountsRegistry> = {};
  if (kind !== 'listener') for (const item of await decryptBatches(await cache.all(), encryptor, 500)) models[item.id] = item;
  const stop = kind === 'modelos' ? undefined : await cache.listen(() => {});
  held = models;
  release = async () => { stop?.(); await cache.destroy(); };
  return `${kind} ${n}: ${Object.keys(models).length} modelos`;
}

Object.assign(window, { bench: { state, run, hold, held: () => held } });
state.status = 'página pronta';
