import { beforeEach, expect, it, vi } from 'vitest';
import { AccountsRegistry, Category, CreditCardRegistry, RegistryType, TransferTransaction } from '@models';
import { createEmbedderCategoryScorer } from '@features/categorization/infra/embedderCategoryScorer';
import { CategorizationService } from './CategorizationService';

const store = vi.hoisted(() => ({
  accountTransactions: { getCache: vi.fn(), saveAll: vi.fn() },
  creditCardsTransactions: { getCache: vi.fn(), saveAll: vi.fn() },
  categories: { getCache: vi.fn() },
}));
const search = vi.hoisted(() => ({ modelId: 'onnx-community/embeddinggemma-300m-ONNX@test', modelStatus: { state: 'idle' }, embed: vi.fn() }));
/** walkLocal() gives what getCache() has, as the whole history on the device. */
for (const repository of [store.accountTransactions, store.creditCardsTransactions]) {
  Object.assign(repository, { walkLocal: async (_: unknown, visit: (items: unknown[]) => void) => { visit(repository.getCache()); return { complete: true }; } });
}
Object.assign(store.categories, { waitUntilReady: async () => {} });
const service = new CategorizationService(store as any, createEmbedderCategoryScorer(() => search.modelStatus.state === 'ready' ? search : null));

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
  const engine = await service.loadCategorySuggestionEngine();
  expect(engine.suggest({ description: 'quiosque' })?.categoryId).toBe('c1');
  expect(engine.suggest({ description: 'tabacaria' })?.categoryId).toBe('c1');
  expect(engine.suggest({ description: 'xpto' })).toBeNull();
});

it('lists uncategorized transactions of both kinds', async () => {
  store.accountTransactions.getCache.mockReturnValue([account('a', 'X'), transfer('t'), account('done', 'Y', 'c1')]);
  store.creditCardsTransactions.getCache.mockReturnValue([card('b', 'Z')]);
  expect((await service.loadUncategorizedTransactions()).groups.map(([{ id }]) => id)).toEqual(['a', 'b']);
});

it('lists the uncategorized installments of a purchase as one decision', async () => {
  const installment = (number: number, categoryId?: string) =>
    Object.assign(card('i' + number, 'XPTO', categoryId), { installment: { groupId: 'purchase', number, total: 3 } });
  store.accountTransactions.getCache.mockReturnValue([]);
  store.creditCardsTransactions.getCache.mockReturnValue([installment(1, 'c1'), installment(2), installment(3), card('single', 'Z')]);
  const { groups } = await service.loadUncategorizedTransactions();
  expect(groups.map((group) => group.map(({ id }) => id))).toEqual([['i2', 'i3'], ['single']]);
});

it('saves only the category, in the repository of the transaction', async () => {
  await service.saveReviewedCategory([card('b', 'Z'), card('c', 'Z')], 'c1');
  expect(store.creditCardsTransactions.saveAll).toHaveBeenCalledWith([{ id: 'b', categoryId: 'c1' }, { id: 'c', categoryId: 'c1' }], { merge: true });
  expect(store.accountTransactions.saveAll).not.toHaveBeenCalled();
});

it('counts the installments of a purchase as one decision', async () => {
  const installments = [1, 2, 3, 4].map((number) =>
    Object.assign(card('i' + number, 'XPTO', 'c1'), { installment: { groupId: 'purchase', number, total: 4 } }));
  store.accountTransactions.getCache.mockReturnValue([]);
  store.creditCardsTransactions.getCache.mockReturnValue(installments);
  const grouped = (await service.loadCategorySuggestionEngine()).suggest({ description: 'XPTO' });
  store.creditCardsTransactions.getCache.mockReturnValue([installments[0]]);
  const single = (await service.loadCategorySuggestionEngine()).suggest({ description: 'XPTO' });
  expect(grouped?.confidence).toBe(single?.confidence);
});

it('asks the embedding model only when it is ready', async () => {
  store.accountTransactions.getCache.mockReturnValue([]);
  store.creditCardsTransactions.getCache.mockReturnValue([]);
  search.embed.mockImplementation(async (texts: string[]) => texts.map(() => Float32Array.from([1, 0])));
  const engine = await service.loadCategorySuggestionEngine();
  expect(await engine.suggestWithSemantics({ description: 'noite fora' })).toBeNull();
  expect(search.embed).not.toHaveBeenCalled();
  search.modelStatus.state = 'ready';
  expect((await engine.suggestWithSemantics({ description: 'noite fora' }))?.categoryId).toBe('c1');
});
