/**
 * Loads a Mobills export into the local Firebase emulators, for a new test account.
 * It only talks to this computer and uses no Firebase key, so it cannot reach production.
 *
 *   node Importer/src/mobillsToDocker.mjs <folder with the converted xlsx .json files> [email]
 */
import fs from 'node:fs';
import path from 'node:path';

const [folder, email = 'mobills@wads.dev'] = process.argv.slice(2);
if (!folder) throw new Error('Inform the folder with the converted .json files');

const PROJECT = 'goldenunicornfc';
const AUTH = 'http://localhost:8004';
const FIRESTORE = 'http://localhost:8008';
const DOCUMENTS = `projects/${PROJECT}/databases/(default)/documents`;
const BATCH_SIZE = 400;
const ACCOUNT_TYPES = { 'Conta Corrente': 'CURRENT', 'Poupança': 'SAVINGS', Investimentos: 'INVESTMENT', Dinheiro: 'CASH' };
const REGISTRY_TYPE = { account: 0, credit: 2, transfer: 4 };
const now = new Date();

const read = (name) => JSON.parse(fs.readFileSync(path.join(folder, `${name}.json`), 'utf8'));
const cents = (value) => Math.round((value || 0) * 100) / 100;
const toColor = (color) => (color ? `#${(color & 0xffffff).toString(16).padStart(6, '0')}` : undefined);
const toTags = (tags) => (tags ? String(tags).split(',').map((tag) => tag.trim()).filter(Boolean) : []);
const toText = (value) => (value === null || value === undefined ? '' : String(value));
const id = (kind, value) => `mobills-${kind}-${value}`;

async function request(url, body) {
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${response.status} ${(await response.text()).slice(0, 300)}`);
  return response.json();
}

function toValue(value) {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new Error('Invalid date');
    return { timestampValue: value.toISOString() };
  }
  if (Array.isArray(value)) return { arrayValue: { values: value.map(toValue) } };
  if (typeof value === 'object') return { mapValue: { fields: toFields(value) } };
  if (typeof value === 'number') return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  if (typeof value === 'boolean') return { booleanValue: value };
  return { stringValue: String(value) };
}
const toFields = (data) => Object.fromEntries(Object.entries(data)
  .filter(([, value]) => value !== undefined && value !== null).map(([key, value]) => [key, toValue(value)]));

async function createUser() {
  const idToken = JSON.stringify({ sub: email, email, name: 'Mobills', email_verified: true });
  const { localId } = await request(`${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=local`, {
    postBody: `providerId=google.com&id_token=${encodeURIComponent(idToken)}`, requestUri: 'http://localhost', returnSecureToken: true,
  });
  return localId;
}

async function save(userId, collection, items) {
  for (let start = 0; start < items.length; start += BATCH_SIZE) {
    const writes = items.slice(start, start + BATCH_SIZE).map(({ id: documentId, ...data }) => ({
      update: {
        name: `${DOCUMENTS}/Users/${userId}/${collection}/${documentId}`,
        fields: toFields({ ...data, _createdAt: now, _updatedAt: now }),
      },
    }));
    await request(`${FIRESTORE}/v1/${DOCUMENTS}:commit`, { writes });
  }
  console.log(collection.padEnd(22), items.length);
}

const { documents: banks = [] } = await request(`${FIRESTORE}/v1/${DOCUMENTS}/Banks?pageSize=300`);
// Some banks share the full name, such as Itaú and Credicard: the one named after it wins
const isMainBrand = ({ fields }) => fields.fullName?.stringValue.toLowerCase().includes(fields.name?.stringValue.toLowerCase());
banks.sort((a, b) => Number(isMainBrand(a)) - Number(isMainBrand(b)));
const bankIds = new Map(banks.flatMap(({ name, fields }) => [fields.name, fields.fullName]
  .filter((text) => text?.stringValue).map((text) => [text.stringValue.trim().toLowerCase(), name.split('/').pop()])));

const userId = await createUser();
const existing = await request(`${FIRESTORE}/v1/${DOCUMENTS}/Users/${userId}/Accounts?pageSize=1`);
if (existing.documents?.length) throw new Error(`${email} already has data. Use another email.`);

const sourceCategories = read('categorias');
const roots = new Map(sourceCategories.filter((item) => !item.categoria_pai).map((item) => [item.nome, item]));
const toIcon = (item) => (typeof item?.icone === 'string' ? item.icone : undefined);
const categories = sourceCategories.map((item) => {
  const parent = item.categoria_pai ? roots.get(item.categoria_pai) : undefined;
  return {
    id: id('category', item.id), name: toText(item.nome), icon: toIcon(item) ?? toIcon(parent) ?? 'tag',
    color: toColor(item.cor ?? parent?.cor), parentId: parent && id('category', parent.id),
  };
});
const categoryOf = (item) => id('category', item.sub_categoria_id || item.categoria_id);

const withoutBank = [];
const accounts = read('contas').map((item) => {
  const bankId = bankIds.get(toText(item.instituicao).trim().toLowerCase());
  if (!bankId) withoutBank.push(item.nome);
  return {
    id: id('account', item.id), name: toText(item.nome), initialBalance: cents(item.saldo_inicial), bankId: bankId ?? bankIds.get('outros') ?? '',
    type: ACCOUNT_TYPES[item.tipo] ?? 'CURRENT', archived: Boolean(item.arquivado), color: toColor(item.cor),
    // Mobills does not export this choice
    includeInTotal: !item.arquivado,
  };
});

const cards = read('cartoes').map((item) => ({
  id: id('card', item.id), name: toText(item.nome), limit: cents(item.limite),
  brand: item.bandeira === 'Outro' ? 'elo' : toText(item.bandeira).toLowerCase(),
  accountId: id('account', item.conta_id), closingDay: item.fechamento, dueDay: item.vencimento, archived: Boolean(item.arquivado),
}));

const toEntry = (kind, item, date, sign) => ({
  id: id(kind, item.id), type: REGISTRY_TYPE.account, accountId: id('account', item.conta_id),
  value: sign * cents(item.valor), description: toText(item.descricao), date: new Date(date),
  paid: item.situacao !== 'PENDENTE', tags: toTags(item.tags), categoryId: categoryOf(item),
  observation: item.observacao ? toText(item.observacao) : undefined,
});

// Each transfer comes as two rows with the same id
const transferRows = Map.groupBy(read('transferencias'), (item) => item.id);
const transfers = [...transferRows].flatMap(([transferId, rows]) => {
  const source = rows.find((item) => item.descricao === 'Transferência de Saída');
  const target = rows.find((item) => item.descricao === 'Transferência de Entrada');
  if (rows.length !== 2 || !source || !target) throw new Error(`Transfer ${transferId} is not a pair`);
  const transfer = {
    transferId: id('transfer', transferId), sourceAccountId: id('account', source.conta_id), targetAccountId: id('account', target.conta_id),
  };
  return [[source, -1, 'out'], [target, 1, 'in']].map(([item, sign, side]) => ({
    id: id(`transfer-${side}`, transferId), type: REGISTRY_TYPE.transfer, transfer, accountId: id('account', item.conta_id),
    value: sign * cents(item.valor), description: item.observacao ? toText(item.observacao) : 'Transferência',
    date: new Date(item.data_transferencia), paid: true, tags: toTags(item.tags), categoryId: 'transfer',
  }));
});
const entries = [
  ...read('despesas').map((item) => toEntry('expense', item, item.data_despesa, -1)),
  ...read('receitas').map((item) => toEntry('income', item, item.data_receita, 1)),
  ...transfers,
];

// Purchases are positive on cards, and refunds negative, as in Mobills
const purchases = read('despesas_de_cartao').map((item) => ({
  id: id('purchase', item.id), type: REGISTRY_TYPE.credit, cardId: id('card', item.cartao_id), month: item.mes, year: item.ano,
  value: cents(item.valor), description: toText(item.descricao), date: new Date(item.data_despesa), paid: true,
  tags: toTags(item.tags), categoryId: categoryOf(item), observation: item.observacao ? toText(item.observacao) : undefined,
}));

const invoices = read('faturas').map((item) => {
  const date = new Date(item.data_fatura);
  return {
    id: id('invoice', item.id), cardId: id('card', item.cartao_id), invoiceDate: date,
    year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, value: cents(item.valor),
    paymentDate: new Date(item.data_pagamento), paymentAccountId: id('account', item.conta_id), paidValue: cents(item.valor_pago),
  };
});

await save(userId, 'Categories', categories);
await save(userId, 'Accounts', accounts);
await save(userId, 'CreditCards', cards);
await save(userId, 'AccountsRegistries', entries);
await save(userId, 'CreditCardRegistries', purchases);
await save(userId, 'CreditCardInvoices', invoices);
if (withoutBank.length) console.log('Accounts saved with the bank "Outros":', withoutBank.length);
console.log(`Ready. Sign in with ${email} at https://finance.local.wads.dev`);
