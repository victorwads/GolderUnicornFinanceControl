import type { AccountsRegistry } from '@models';
import type { makeReferenceData } from './synthetic';

export type Reference = ReturnType<typeof makeReferenceData>;

/** Dublê mínimo com a mesma forma de cache do BaseRepository, para rodar os serviços reais. */
export function makeRepositories(transactions: AccountsRegistry[], reference: Reference): any {
  const repo = (items: any[]) => {
    const cache: Record<string, any> = Object.fromEntries(items.map((item) => [item.id, item]));
    return {
      getCache: () => Object.values(cache).filter((item) => !item._deletedAt),
      getLocalById: (id?: string) => cache[id ?? ''],
    };
  };
  const firstRegistryDate = transactions.reduce((min, { date }) => (date < min ? date : min), new Date());
  return {
    accounts: repo(reference.accounts),
    categories: repo(reference.categories),
    creditCards: repo(reference.cards),
    creditCardsInvoices: repo(reference.invoices),
    accountTransactions: Object.assign(repo(transactions), { firstRegistryDate }),
  };
}

/** Alternativa: uma passada gera a soma por conta e mês; o saldo vira soma de poucas células. */
export function buildMonthlyAggregates(transactions: AccountsRegistry[], reference: Reference) {
  const totals = new Map<string, Map<number, number>>();
  const add = (accountId: string, date: Date, value: number) => {
    let account = totals.get(accountId);
    if (!account) totals.set(accountId, account = new Map());
    const month = date.getFullYear() * 12 + date.getMonth();
    account.set(month, (account.get(month) ?? 0) + value);
  };
  for (const item of transactions) if (item.paid) add(item.accountId, item.date, item.value);
  for (const invoice of reference.invoices) {
    if (invoice.paid) add(invoice.paymentAccountId!, invoice.paymentDate!, -invoice.value);
  }
  return totals;
}

export function balanceFromAggregates(
  totals: ReturnType<typeof buildMonthlyAggregates>, reference: Reference, accountId: string, date = new Date(),
) {
  const until = date.getFullYear() * 12 + date.getMonth();
  let sum = reference.accounts.find(({ id }) => id === accountId)?.initialBalance ?? 0;
  totals.get(accountId)?.forEach((value, month) => { if (month <= until) sum += value; });
  return sum;
}

const normalize = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** Alternativa: texto normalizado uma vez, busca por substring sem acento. */
export function buildTextIndex(transactions: AccountsRegistry[], reference: Reference) {
  const names = new Map([...reference.accounts, ...reference.categories].map(({ id, name }) => [id, name ?? '']));
  return transactions.map((item) => ({
    item,
    text: normalize(`${item.description} ${names.get(item.accountId)} ${names.get(item.categoryId ?? '') ?? ''}`),
  }));
}

export function searchTextIndex(index: ReturnType<typeof buildTextIndex>, query: string, limit = 200) {
  const tokens = normalize(query).split(/\s+/).filter(Boolean);
  return index
    .filter(({ text }) => tokens.every((token) => text.includes(token)))
    .sort((a, b) => b.item.date.getTime() - a.item.date.getTime())
    .slice(0, limit);
}
