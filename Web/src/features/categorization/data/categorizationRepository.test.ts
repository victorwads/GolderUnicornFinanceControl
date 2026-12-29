import { beforeEach, expect, it, vi } from 'vitest';
import { AccountsRegistry, Category, CreditCardRegistry, RegistryType, TransferTransaction } from '@models';
import { loadCategorySuggestionEngine, loadUncategorizedTransactions, saveReviewedCategory } from './categorizationRepository';

const store = vi.hoisted(() => ({
  accountTransactions: { getCache: vi.fn(), set: vi.fn() },
  creditCardsTransactions: { getCache: vi.fn(), set: vi.fn() },
  categories: { getCache: vi.fn() },
}));
const search = vi.hoisted(() => ({ modelId: 'm', modelStatus: { state: 'idle' }, embed: vi.fn() }));
vi.mock('@repositories', () => ({ default: () => store, waitUntilReady: async () => {}, getCurrentRepositoryUserId: () => 'user' }));
vi.mock('@features/semantic-search', () => ({ getActiveSemanticSearch: () => search }));

const date = new Date(2026, 1, 1);
const account = (id: string, description: string, categoryId?: string) =>
  new AccountsRegistry(id, RegistryType.ACCOUNT, 'acc', -10, description, date, true, [], categoryId);
const card = (id: string, description: string, categoryId?: string) => new CreditCardRegistry(id, 'card', 2, 2026, date, description, 10, [], categoryId);
// Repositories rebuild transfers as plain account transactions of type TRANSFER.
const transfer = (id: string, categoryId?: string) => Object.assign(account(id, 'XPTO', categoryId), { type: RegistryType.TRANSFER });

beforeEach(() => {
  vi.clearAllMocks();
  store.categories.getCache.mockReturnValue([new Category('c1', 'Rolês'), new Category(TransferTransaction.categoryId, 'Transferência')]);
});

it('learns from account and card transactions but not from transfers', async () => {
  store.accountTransactions.getCache.mockReturnValue([account('a', 'QUIOSQUE', 'c1'), transfer('t', 'c1')]);
  store.creditCardsTransactions.getCache.mockReturnValue([card('b', 'TABACARIA', 'c1')]);
  const engine = await loadCategorySuggestionEngine();
  expect(engine.suggest({ description: 'quiosque' })?.categoryId).toBe('c1');
  expect(engine.suggest({ description: 'tabacaria' })?.categoryId).toBe('c1');
  expect(engine.suggest({ description: 'xpto' })).toBeNull();
});

it('lists uncategorized transactions of both kinds', async () => {
  store.accountTransactions.getCache.mockReturnValue([account('a', 'X'), transfer('t'), account('done', 'Y', 'c1')]);
  store.creditCardsTransactions.getCache.mockReturnValue([card('b', 'Z')]);
  expect((await loadUncategorizedTransactions()).map(({ id }) => id)).toEqual(['a', 'b']);
});

it('saves only the category, in the repository of the transaction', async () => {
  await saveReviewedCategory(card('b', 'Z'), 'c1');
  expect(store.creditCardsTransactions.set).toHaveBeenCalledWith({ id: 'b', categoryId: 'c1' }, true);
  expect(store.accountTransactions.set).not.toHaveBeenCalled();
});

it('counts the installments of a purchase as one decision', async () => {
  const installments = [1, 2, 3, 4].map((number) =>
    Object.assign(card('i' + number, 'XPTO', 'c1'), { installment: { groupId: 'purchase', number, total: 4 } }));
  store.accountTransactions.getCache.mockReturnValue([]);
  store.creditCardsTransactions.getCache.mockReturnValue(installments);
  const grouped = (await loadCategorySuggestionEngine()).suggest({ description: 'XPTO' });
  store.creditCardsTransactions.getCache.mockReturnValue([installments[0]]);
  const single = (await loadCategorySuggestionEngine()).suggest({ description: 'XPTO' });
  expect(grouped?.confidence).toBe(single?.confidence);
});

it('asks the embedding model only when it is ready', async () => {
  store.accountTransactions.getCache.mockReturnValue([]);
  store.creditCardsTransactions.getCache.mockReturnValue([]);
  search.embed.mockImplementation(async (texts: string[]) => texts.map(() => Float32Array.from([1, 0])));
  const engine = await loadCategorySuggestionEngine();
  expect(await engine.suggestWithSemantics({ description: 'noite fora' })).toBeNull();
  expect(search.embed).not.toHaveBeenCalled();
  search.modelStatus.state = 'ready';
  expect((await engine.suggestWithSemantics({ description: 'noite fora' }))?.categoryId).toBe('c1');
});
