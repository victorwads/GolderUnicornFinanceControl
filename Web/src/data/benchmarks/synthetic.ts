import Encryptor from '../crypt/Encryptor';
import { Account, AccountsRegistry, Category, CreditCard, CreditCardInvoice } from '@models';

/** Dados 100% sintéticos e determinísticos (mesma semente = mesmos dados). */

export const SIZES: Record<number, { months: number }> = {
  1000: { months: 12 },
  10000: { months: 60 },
  50000: { months: 120 },
};

export const PASSWORD = 'benchmark-only-password';
export const ENCRYPTION_VERSION = 1;
const ACCOUNTS = 8;
const CATEGORIES = 40;
const CARDS = 3;

const PLACES = ['Padaria', 'Supermercado', 'Farmácia', 'Posto', 'Restaurante', 'Livraria', 'Café', 'Açougue', 'Papelaria', 'Oficina'];
const NAMES = ['São João', 'Central', 'da Esquina', 'Boa Vista', 'do Bairro', 'Avenida', 'Primavera', 'Horizonte', 'Estação', 'Mirante'];
const TAGS = ['casa', 'viagem', 'trabalho', 'lazer'];

export type RawDoc = { id: string; data: Record<string, any> };

function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const makeId = (random: () => number) =>
  Array.from({ length: 20 }, () => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(random() * 62)]).join('');

export function makeReferenceData(n: number) {
  const random = mulberry32(7);
  const now = new Date();
  const { months } = SIZES[n];
  const accounts = Array.from({ length: ACCOUNTS }, (_, i) =>
    Object.assign(Object.create(Account.prototype), {
      id: makeId(random), name: `Conta ${i}`, initialBalance: 100 * i, archived: false, includeInTotal: true,
    }) as Account);
  const categories = Array.from({ length: CATEGORIES }, (_, i) =>
    Object.assign(Object.create(Category.prototype), { id: makeId(random), name: `Categoria ${i}` }) as Category);
  const cards = Array.from({ length: CARDS }, (_, i) =>
    Object.assign(Object.create(CreditCard.prototype), {
      id: makeId(random), name: `Cartão ${i}`, accountId: accounts[i].id,
    }) as CreditCard);
  const invoices = cards.flatMap((card) => Array.from({ length: months - 1 }, (_, i) => {
    const date = new Date(now.getFullYear(), now.getMonth() - months + 2 + i, 1);
    const value = 500 + Math.floor(random() * 200000) / 100;
    return new CreditCardInvoice(
      makeId(random), card.id, date, date.getFullYear(), date.getMonth() + 1, value, date, card.accountId, value,
    );
  }));
  return { accounts, categories, cards, invoices };
}

/** Campos no formato que `toFirestore` entrega ao Encryptor. */
export function makePlainTransactions(n: number, reference: ReturnType<typeof makeReferenceData>): RawDoc[] {
  const random = mulberry32(42);
  const now = Date.now();
  const first = new Date(new Date().getFullYear(), new Date().getMonth() - SIZES[n].months + 1, 5).getTime();
  const pick = <T,>(items: T[]) => items[Math.floor(random() * items.length)];

  return Array.from({ length: n }, (_, i) => {
    const date = new Date(i === 0 ? first : first + Math.floor(random() * (now - first)));
    const data: Record<string, any> = {
      _createdAt: date,
      _updatedAt: date,
      type: 0,
      accountId: pick(reference.accounts).id,
      categoryId: pick(reference.categories).id,
      paid: random() > 0.05,
      value: Math.floor((random() - 0.6) * 100000) / 100,
      description: `${pick(PLACES)} ${pick(NAMES)} ${1000 + Math.floor(random() * 9000)}`,
      date,
      tags: random() < 0.2 ? [pick(TAGS)] : [],
    };
    if (random() < 0.1) data.observation = 'Observação sintética com algumas palavras a mais';
    return { id: makeId(random), data };
  });
}

export async function makeEncryptor(): Promise<Encryptor> {
  const encryptor = new Encryptor(ENCRYPTION_VERSION);
  await encryptor.initWithHash(await Encryptor.createHash(PASSWORD));
  return encryptor;
}

export async function encryptAll(docs: RawDoc[], encryptor: Encryptor): Promise<RawDoc[]> {
  const result: RawDoc[] = [];
  for (let i = 0; i < docs.length; i += 500) {
    result.push(...await Promise.all(
      docs.slice(i, i + 500).map(async ({ id, data }) => ({ id, data: await encryptor.encrypt(data) }))
    ));
  }
  return result;
}

export const toModel = (id: string, data: Record<string, any>): AccountsRegistry =>
  Object.assign(new (AccountsRegistry as any)(), { id }, data);
