import {
  AccountsRegistry, CreditCardRegistry, InvoiceTransaction, RegistryType, TransferTransaction, type Transaction,
} from '@models';
import getRepositories, { getCurrentRepositoryUserId, waitUntilReady } from '@repositories';
import { getActiveSemanticSearch } from '@features/semantic-search';
import { CategorySuggestionEngine } from '../domain/CategorySuggestionEngine';
import { selectUncategorized } from '../domain/uncategorizedReview';
import type { CategorizedEntry, CategoryInfo, SemanticCategoryScorer } from '../domain/types';
import { createEmbedderCategoryScorer } from '../infra/embedderCategoryScorer';

export type ReviewedTransaction = AccountsRegistry | CreditCardRegistry;

const SYSTEM_CATEGORY_IDS = [TransferTransaction.categoryId, InvoiceTransaction.categoryId];

/** Shared by all forms, so category vectors are computed once. Has no effect until the user loads the model. */
const activeSemanticScorer = createEmbedderCategoryScorer(() => {
  const userId = getCurrentRepositoryUserId();
  const search = userId ? getActiveSemanticSearch(userId) : null;
  return search?.modelStatus.state === 'ready' ? search : null;
});

export function isTransfer(transaction: Transaction): boolean {
  return transaction.type === RegistryType.TRANSFER
    || transaction.type === RegistryType.INVOICE
    || SYSTEM_CATEGORY_IDS.includes(transaction.categoryId ?? '');
}

export function userCategories(categories: CategoryInfo[]): CategoryInfo[] {
  return categories.filter(({ id }) => !SYSTEM_CATEGORY_IDS.includes(id));
}

export function toCategorizedEntry(transaction: Transaction): CategorizedEntry | undefined {
  if (!transaction.categoryId || !transaction.description || transaction._deletedAt || isTransfer(transaction)) return undefined;
  const isCard = transaction.type === RegistryType.CREDIT;
  const purchaseId = (transaction as Partial<CreditCardRegistry>).installment?.groupId;
  return {
    // All installments of a purchase are a single decision.
    id: purchaseId ?? transaction.id,
    description: transaction.description,
    categoryId: transaction.categoryId,
    date: transaction.date,
    amount: Math.abs(transaction.value),
    // Older card purchases were saved with either sign, so the sign says nothing here.
    direction: isCard || transaction.value < 0 ? 'expense' : 'income',
  };
}

async function loadTransactions(): Promise<ReviewedTransaction[]> {
  await waitUntilReady('accountTransactions', 'creditCardsTransactions');
  const { accountTransactions, creditCardsTransactions } = getRepositories();
  return [...accountTransactions.getCache(), ...creditCardsTransactions.getCache()];
}

/** Builds the engine from what is already in the local cache. */
export async function loadCategorySuggestionEngine(
  semanticScorer: SemanticCategoryScorer = activeSemanticScorer,
): Promise<CategorySuggestionEngine> {
  const [transactions] = await Promise.all([loadTransactions(), waitUntilReady('categories')]);
  return new CategorySuggestionEngine({
    categories: userCategories(getRepositories().categories.getCache()),
    history: transactions.map(toCategorizedEntry).filter((entry) => entry !== undefined),
    semanticScorer,
  });
}

export async function loadUncategorizedTransactions(): Promise<ReviewedTransaction[]> {
  return selectUncategorized(await loadTransactions(), isTransfer);
}

/** Writes only the category, so that a review never overwrites other changes to the transaction. */
export async function saveReviewedCategory(transaction: ReviewedTransaction, categoryId: string): Promise<void> {
  const { accountTransactions, creditCardsTransactions } = getRepositories();
  const repository = transaction.type === RegistryType.CREDIT ? creditCardsTransactions : accountTransactions;
  await repository.set({ id: transaction.id, categoryId }, true);
}
