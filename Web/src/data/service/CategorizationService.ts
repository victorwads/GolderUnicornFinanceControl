import {
  AccountsRegistry, CreditCardRegistry, InvoiceTransaction, RegistryType, TransferTransaction, type Transaction,
} from '@models';
import type { Repositories } from '@repositories';
import { CategorySuggestionEngine } from '@features/categorization/domain/CategorySuggestionEngine';
import { groupByPurchase, selectUncategorized } from '@features/categorization/domain/uncategorizedReview';
import type { CategorizedEntry, CategoryInfo, SemanticCategoryScorer, SuggestionInput } from '@features/categorization/domain/types';

export type ReviewedTransaction = AccountsRegistry | CreditCardRegistry;

const SYSTEM_CATEGORY_IDS = [TransferTransaction.categoryId, InvoiceTransaction.categoryId];

export function isTransfer(transaction: Transaction): boolean {
  return transaction.type === RegistryType.TRANSFER
    || transaction.type === RegistryType.INVOICE
    || SYSTEM_CATEGORY_IDS.includes(transaction.categoryId ?? '');
}

/** Leaves out the fixed categories of transfers and card invoices. */
export function userCategories<T extends CategoryInfo>(categories: T[]): T[] {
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

export interface Uncategorized {
  /** One group per decision: a single entry, or the uncategorized installments of a purchase. */
  groups: ReviewedTransaction[][];
  /** Older periods are not on this device, so there may be more. */
  isPartial: boolean;
}

/** Lets the next suggestions use a choice that was just saved. */
export function learnChoice(engine: CategorySuggestionEngine, transaction: ReviewedTransaction, categoryId: string): void {
  const entry = toCategorizedEntry({ ...transaction, categoryId } as ReviewedTransaction);
  if (entry) engine.learn(entry);
}

/** What the engine needs to know about a saved transaction. */
export function toSuggestionInput(transaction: ReviewedTransaction): SuggestionInput {
  const isExpense = transaction.type === RegistryType.CREDIT || transaction.value < 0;
  return { description: transaction.description, amount: Math.abs(transaction.value), direction: isExpense ? 'expense' : 'income' };
}

/** Category suggestions and review, over the transaction history. */
export class CategorizationService {
  constructor(private readonly repositories: Repositories, private readonly semanticScorer: SemanticCategoryScorer) {}

  /**
   * The only read of the transaction history: both the engine and the uncategorized list come from here.
   * Reads what is on this device, never the network. False when older periods were never downloaded.
   */
  private async walkTransactions(visit: (items: ReviewedTransaction[]) => void): Promise<boolean> {
    // Without waiting for the transaction repositories: that would read everything into memory
    const { accountTransactions, creditCardsTransactions } = this.repositories;
    let isComplete = true;
    for (const repository of [accountTransactions, creditCardsTransactions]) {
      const { complete } = await repository.walkLocal({}, (items: ReviewedTransaction[]) => {
        // Entries that could not be decrypted keep this mark, and their texts are unreadable.
        visit(items.filter((item) => !(item as { encrypted?: unknown }).encrypted));
      });
      isComplete &&= complete;
    }
    return isComplete;
  }

  /** Builds the engine from the history on this device. */
  async loadCategorySuggestionEngine(): Promise<CategorySuggestionEngine> {
    await this.repositories.categories.waitUntilReady();
    const history: CategorizedEntry[] = [];
    await this.walkTransactions((items) => {
      for (const item of items) {
        const entry = toCategorizedEntry(item);
        if (entry) history.push(entry);
      }
    });
    return new CategorySuggestionEngine({
      categories: userCategories(this.repositories.categories.getCache()),
      history,
      semanticScorer: this.semanticScorer,
    });
  }

  async loadUncategorizedTransactions(): Promise<Uncategorized> {
    await this.repositories.categories.waitUntilReady();
    const activeCategoryIds = new Set(this.repositories.categories.getCache().map(({ id }) => id));
    const found: ReviewedTransaction[] = [];
    const isComplete = await this.walkTransactions((items) => {
      found.push(...items.filter((item) => !isTransfer(item) && !activeCategoryIds.has(item.categoryId ?? '')));
    });
    const uncategorized = selectUncategorized(found, activeCategoryIds);
    return { groups: groupByPurchase(uncategorized as CreditCardRegistry[]) as ReviewedTransaction[][], isPartial: !isComplete };
  }

  /** Writes only the category, so that a review never overwrites other changes. One batch for the group. */
  async saveReviewedCategory(group: ReviewedTransaction[], categoryId: string): Promise<void> {
    const { accountTransactions, creditCardsTransactions } = this.repositories;
    const repository = group[0].type === RegistryType.CREDIT ? creditCardsTransactions : accountTransactions;
    const changes = group.map(({ id }) => ({ id, categoryId }));
    await repository.saveAll(changes as never[], { merge: true });
  }
}
