import { vi } from "vitest";
import {
  Account, AccountsRegistry, Bank, Category, CreditCard, CreditCardRegistry, RecurrentTransaction, RegistryType,
  type DocumentModel,
} from "@models";
import type { Repositories, WriteState } from "@repositories";

/** In-memory stand-in for a repository, following the write contract of BaseRepository. */
export class FakeRepository<M extends DocumentModel> {
  private items = new Map<string, M>();
  private rejectedListeners: ((ids: string[], error: Error) => void)[] = [];
  private nextId = 0;
  public writeState: WriteState = "synced";
  public writeError: Error | null = null;

  constructor(private name: string, public modelClass: any, items: M[] = []) {
    items.forEach((item) => this.items.set(item.id, item));
  }

  get entityName() { return this.name; }
  newId = () => `${this.name}-new${++this.nextId}`;
  waitUntilReady = async () => {};
  getLocalById = (id?: string) => this.items.get(id ?? "");
  getCache = () => [...this.items.values()].filter((item) => !item._deletedAt);
  put = (item: M) => { this.items.set(item.id, item); return item; };

  private async write(): Promise<WriteState> {
    await new Promise((resolve) => setTimeout(resolve, 1));
    if (this.writeError) throw this.writeError;
    return this.writeState;
  }

  saveAll = vi.fn(async (models: M[], { merge = false } = {}) => {
    const state = await this.write();
    models.forEach((model) => {
      const current = this.items.get(model.id);
      this.items.set(model.id, merge && current ? Object.assign(Object.create(Object.getPrototypeOf(current)), current, model) : model);
    });
    return state;
  });

  delete = vi.fn(async (id: string) => {
    const state = await this.write();
    const item = this.items.get(id)!;
    this.items.set(id, Object.assign(Object.create(Object.getPrototypeOf(item)), item, { _deletedAt: new Date() }));
    return state;
  });

  addWriteRejectedListener = (listener: (ids: string[], error: Error) => void) => {
    this.rejectedListeners.push(listener);
    return () => {};
  };
  rejectLater = (ids: string[]) => this.rejectedListeners.forEach((listener) => listener(ids, new Error("denied")));

  set = vi.fn(async (_model: unknown, _merge?: boolean) => {});
  getAll = vi.fn(async () => this.getCache());
}

export function createRepositories() {
  const transferLeg = (id: string, accountId: string, value: number) => Object.assign(
    new AccountsRegistry(id, RegistryType.TRANSFER, accountId, value, "Reserva", new Date(2026, 4, 2), true, [], "transfer"),
    { transfer: { transferId: "t", sourceAccountId: "acc1", targetAccountId: "acc2" } },
  );
  const fakes = {
    banks: new FakeRepository("banks", Bank, [new Bank("bank1", "Nubank")]),
    accounts: new FakeRepository("accounts", Account, [
      new Account("acc1", "Conta A", 100, "bank1", undefined, false, "#112233"),
      new Account("acc2", "Conta B", 0, "bank1", undefined, false, "#445566"),
    ]),
    categories: new FakeRepository("categories", Category, [
      new Category("transfer", "Transferência", "money-bill-transfer", "#44012c"),
      new Category("food", "Alimentação", "utensils", "#ffffff"),
      new Category("lunch", "Almoço", "utensils", "#ffffff", "food"),
      new Category("extra", "Extra", "utensils", "#ffffff"),
    ]),
    creditCards: new FakeRepository("creditCards", CreditCard, [new CreditCard("card1", "Roxinho", 1000, "Visa", "acc1", 10, 17)]),
    accountTransactions: new FakeRepository<AccountsRegistry>("accountTransactions", AccountsRegistry, [
      new AccountsRegistry("tx1", RegistryType.ACCOUNT, "acc1", -50, "Mercado", new Date(2026, 4, 1, 12), false, [], "lunch", "nota"),
      transferLeg("out", "acc1", -100),
      transferLeg("in", "acc2", 100),
    ]),
    creditCardsTransactions: new FakeRepository("creditCardsTransactions", CreditCardRegistry, [
      new CreditCardRegistry("ctx1", "card1", 6, 2026, new Date(2026, 4, 5, 12), "Livraria", 80, [], "extra"),
    ]),
    recurrentTransactions: new FakeRepository("recurrentTransactions", RecurrentTransaction, [
      new RecurrentTransaction("rec1", {
        isCreditCard: true, cardId: "card1", recurrentId: "r", recurrentType: "monthly", recurrentDay: 5,
      }, 40, "Netflix", new Date(2026, 4, 5), "extra"),
    ]),
    aiCalls: new FakeRepository<any>("aiCalls", Object),
    user: {
      getUserData: vi.fn(async () => ({ onboardingDone: true })),
      updateUserData: vi.fn(async () => {}),
    },
  };
  return { ...fakes, asRepositories: fakes as unknown as Repositories };
}
