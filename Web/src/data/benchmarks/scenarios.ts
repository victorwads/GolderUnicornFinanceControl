import Encryptor from '../crypt/Encryptor';
import type { AccountsRegistry } from '@models';
import CurrentTimelineService from '../service/TimelineService';
import { BalanceService as CurrentBalanceService } from '../service/BalanceService';
import { BalanceService as BaselineBalanceService } from './baseline/BalanceService';
import BaselineEncryptor from './baseline/Encryptor';
import BaselineTimelineService from './baseline/TimelineService';
import FinancialMonthPeriod from '../utils/FinancialMonthPeriod';
import { Similarity } from '../../features/assistant/utils/stringSimilarity';
import { buildModels, decryptBatches, decryptOnly, decryptSerial } from './decryptDocument';
import {
  balanceFromAggregates, buildMonthlyAggregates, buildTextIndex, makeRepositories, searchTextIndex, type Reference,
} from './derived';
import type { Measure } from './measure';
import { ENCRYPTION_VERSION, encryptAll, makeEncryptor, makePlainTransactions, makeReferenceData, PASSWORD, type RawDoc } from './synthetic';

export async function makeDataset(n: number) {
  const reference = makeReferenceData(n);
  const encryptor = await makeEncryptor();
  const encrypted = await encryptAll(makePlainTransactions(n, reference), encryptor);
  return { reference, encryptor, encrypted };
}

export async function benchKeyDerivation(measure: Measure) {
  await measure(0, 'chave', 'SHA-256 + importKey (atual)', 20, () => makeEncryptor());
  await measure(0, 'chave', 'PBKDF2-SHA256 600k (alternativa)', 5, async () => {
    const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(PASSWORD), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', iterations: 600_000, salt: new Uint8Array(16) },
      material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
    );
  });
}

export async function benchDecrypt(measure: Measure, n: number, docs: RawDoc[], encryptor: Encryptor) {
  const runs = n > 10000 ? 3 : 5;
  await decryptSerial(docs.slice(0, 500), encryptor);
  const baseline = new BaselineEncryptor(ENCRYPTION_VERSION);
  await baseline.initWithHash(await Encryptor.createHash(PASSWORD));
  await measure(n, 'decifrar', 'antes: serial, só cifra', runs, () => decryptOnly(docs, baseline as unknown as Encryptor));
  const plain = await measure(n, 'decifrar', 'agora: serial, só cifra', runs, () => decryptOnly(docs, encryptor));
  await measure(n, 'decifrar', 'montar modelos', runs, () => buildModels(plain));
  const models = await measure(n, 'decifrar', 'agora: serial, cifra + modelos', runs, () => decryptSerial(docs, encryptor));
  for (const size of [50, 500]) {
    await measure(n, 'decifrar', `lotes de ${size}`, runs, () => decryptBatches(docs, encryptor, size));
  }
  await measure(n, 'decifrar', 'tudo em Promise.all', runs, () => decryptBatches(docs, encryptor, docs.length));
  return models;
}

/** Um blob AES-GCM por mês, no lugar de cerca de quatro chamadas por documento. */
export async function encryptSnapshot(models: AccountsRegistry[], key: CryptoKey) {
  const months = new Map<string, AccountsRegistry[]>();
  for (const model of models) {
    const month = `${model.date.getFullYear()}-${String(model.date.getMonth() + 1).padStart(2, '0')}`;
    if (!months.has(month)) months.set(month, []);
    months.get(month)!.push(model);
  }
  return Promise.all([...months].map(async ([month, items]) => {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plain = new TextEncoder().encode(JSON.stringify(items));
    return { month, iv, data: await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain) };
  }));
}

export async function decryptSnapshot(
  chunks: Awaited<ReturnType<typeof encryptSnapshot>>, key: CryptoKey, revive: (item: any) => AccountsRegistry,
) {
  const lists = await Promise.all(chunks.map(async ({ iv, data }) => {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data);
    return (JSON.parse(new TextDecoder().decode(plain)) as any[]).map(revive);
  }));
  return lists.flat();
}

export async function makeSnapshotKey() {
  return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export type Services = { timeline: CurrentTimelineService; balance: CurrentBalanceService };

export function makeServices(models: AccountsRegistry[], reference: Reference) {
  const repositories = makeRepositories(models, reference);
  const period = new FinancialMonthPeriod(1);
  const before = new BaselineTimelineService(repositories, period);
  const now = new CurrentTimelineService(repositories, period);
  return {
    repositories,
    period,
    antes: { timeline: before, balance: new BaselineBalanceService(repositories.accounts, before as any, period) } as unknown as Services,
    agora: { timeline: now, balance: new CurrentBalanceService(repositories.accounts, now, period) } as Services,
  };
}

export async function benchServices(measure: Measure, n: number, models: AccountsRegistry[], reference: Reference) {
  const services = makeServices(models, reference);
  const { repositories, period } = services;
  const month = period.getPeriodForDate(new Date());
  const runs = 5;
  const slowRuns = n > 10000 ? 1 : 3;

  for (const label of ['antes', 'agora'] as const) {
    const { timeline, balance } = services[label];
    await measure(n, 'timeline', `${label}: mês atual`, runs, () => timeline.getAccountItems({ period: month }));
    await measure(n, 'timeline', `${label}: histórico inteiro`, runs, () => timeline.getAccountItems());
    await measure(n, 'saldo', `${label}: Home a frio, 8 contas + total`, slowRuns, () => {
      balance.reset();
      reference.accounts.forEach(({ id }) => balance.getBalance(id));
      return balance.getTotalBalance();
    });
    await measure(n, 'busca', `${label}: "padaria central"`, runs, () => timeline.getAccountItems({ search: 'padaria central' }));
  }

  const totals = await measure(n, 'saldo', 'protótipo: montar agregados conta x mês', runs, () => buildMonthlyAggregates(models, reference));
  await measure(n, 'saldo', 'protótipo: 8 contas a partir dos agregados', runs, () =>
    reference.accounts.map(({ id }) => balanceFromAggregates(totals, reference, id)));

  const similarity = new Similarity<AccountsRegistry>((item) => item.description);
  await measure(n, 'busca', 'Similarity do assistente', runs, () => similarity.rank('padaria central', repositories.accountTransactions.getCache(), 20));
  const index = await measure(n, 'busca', 'protótipo: montar índice de texto', runs, () => buildTextIndex(models, reference));
  await measure(n, 'busca', 'protótipo: índice de texto "padaria central"', runs, () => searchTextIndex(index, 'padaria central'));

  const items = services.agora.timeline.getAccountItems();
  await measure(n, 'timeline', 'histórico: datas com toLocale* (atual)', slowRuns, () => {
    for (const { registry } of items) {
      registry.date.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' });
      registry.date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    }
  });
  await measure(n, 'timeline', 'histórico: datas com Intl.DateTimeFormat reutilizado', 3, () => {
    const day = new Intl.DateTimeFormat('pt-BR', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' });
    const hour = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' });
    for (const { registry } of items) { day.format(registry.date); hour.format(registry.date); }
  });

  // Confere cada saldo contra a soma direta, em centavos.
  const cents = (value: number) => Math.round(value * 100);
  const direct = (id: string) => cents(
    (reference.accounts.find((account) => account.id === id)?.initialBalance ?? 0)
    + models.reduce((sum, item) => (item.paid && item.accountId === id ? sum + item.value : sum), 0)
    - reference.invoices.reduce((sum, item) => (item.paymentAccountId === id ? sum + item.value : sum), 0));
  const matches = (balanceOf: (id: string) => number) =>
    reference.accounts.filter(({ id }) => Math.abs(cents(balanceOf(id)) - direct(id)) <= 1).length;
  return {
    contas: reference.accounts.length,
    antes: matches((id) => services.antes.balance.getBalance(id)),
    agora: matches((id) => services.agora.balance.getBalance(id)),
    prototipo: matches((id) => balanceFromAggregates(totals, reference, id)),
  };
}
