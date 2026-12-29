import { vi } from "vitest";
import {
  Account, AccountsRegistry, Bank, Category, CreditCard, CreditCardInvoice, CreditCardRegistry, RecurrentTransaction, RegistryType,
  type DocumentModel,
} from "@models";
import type { DateRange, LoadResult, Repositories, WalkOptions, WalkVisitor, WriteState } from "@repositories";

/** In-memory stand-in for a repository, following the write contract of BaseRepository. */
export class FakeRepository<M extends DocumentModel> {
  protected items = new Map<string, M>();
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
  getLocalById = (id?: string): M | undefined => this.items.get(id ?? "");
  getCache = (): M[] => [...this.items.values()].filter((item) => !item._deletedAt);
  /** What was really saved, for the assertions. */
  stored = (id: string): M | undefined => this.items.get(id);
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

type Dated = DocumentModel & { date?: Date; invoiceDate?: Date };
/** An invalid date counts as none, as in the real repository. */
const dateOf = (item: Dated): Date | undefined => {
  const date = item.date ?? item.invoiceDate;
  return date && !Number.isNaN(date.getTime()) ? date : undefined;
};

/** Follows the contract of PeriodRepository: the history is never whole in memory. */
export class FakePeriodRepository<M extends Dated> extends FakeRepository<M> {
  /** Before this day the entries exist only in the server. */
  onDeviceSince: Date | null = null;
  isOnline = true;
  partSize = 2;
  /** Fails when reading this part, counted from 1. */
  failAtPart = 0;
  largestPart = 0;

  override getCache = (): M[] => { throw new Error("The history is not in memory"); };
  override getLocalById = (): M | undefined => { throw new Error("The entry may not be in memory"); };
  override getAll = vi.fn(async (): Promise<M[]> => { throw new Error("Reads everything"); });

  private isOnDevice = (item: M) => !this.onDeviceSince || (dateOf(item) ?? 0) >= this.onDeviceSince;

  loadById = vi.fn(async (id: string) => {
    const item = this.items.get(id);
    if ((!item || !this.isOnDevice(item)) && !this.isOnline) throw new Error("not on this device");
    return item;
  });

  walkLocal = vi.fn(async ({ range }: WalkOptions, visit: WalkVisitor<M>): Promise<LoadResult> => {
    const since = this.onDeviceSince;
    await this.visitParts([...this.items.values()].filter(this.isOnDevice), range, visit);
    const missing = since && (!range || range.start < since)
      ? [{ start: range?.start ?? new Date(-60_000_000_000_000), end: new Date(since.getTime() - 1) }] : [];
    return { complete: !missing.length, confirmed: false, missing };
  });

  walk = vi.fn(async (options: WalkOptions, visit: WalkVisitor<M>): Promise<LoadResult> => {
    if (!this.isOnline || options.signal?.aborted) return this.walkLocal(options, visit);
    const isWhole = !options.range || !this.onDeviceSince || options.range.end >= this.onDeviceSince;
    if (isWhole) this.onDeviceSince = options.range && options.range.start.getTime() > -60_000_000_000_000 ? options.range.start : null;
    return this.walkLocal(options, visit);
  });

  private async visitParts(items: M[], range: DateRange | undefined, visit: WalkVisitor<M>) {
    const chosen = items
      .filter((item) => !item._deletedAt && (!range || !dateOf(item) || (dateOf(item)! >= range.start && dateOf(item)! <= range.end)))
      .sort((a, b) => (dateOf(b)?.getTime() || 0) - (dateOf(a)?.getTime() || 0));
    for (let start = 0, part = 1; start < chosen.length; start += this.partSize, part += 1) {
      if (part === this.failAtPart) throw new Error("read failed");
      const slice = chosen.slice(start, start + this.partSize);
      this.largestPart = Math.max(this.largestPart, slice.length);
      await visit(slice);
    }
  }
}

export class FakeAiCallsRepository extends FakeRepository<any> {
  loadSince = vi.fn(async (_from: Date) => this.getCache());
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
    accountTransactions: new FakePeriodRepository<AccountsRegistry>("accountTransactions", AccountsRegistry, [
      new AccountsRegistry("tx1", RegistryType.ACCOUNT, "acc1", -50, "Mercado", new Date(2026, 4, 1, 12), false, [], "lunch", "nota"),
      transferLeg("out", "acc1", -100),
      transferLeg("in", "acc2", 100),
    ]),
    creditCardsTransactions: new FakePeriodRepository("creditCardsTransactions", CreditCardRegistry, [
      new CreditCardRegistry("ctx1", "card1", 6, 2026, new Date(2026, 4, 5, 12), "Livraria", 80, [], "extra"),
    ]),
    recurrentTransactions: new FakeRepository("recurrentTransactions", RecurrentTransaction, [
      new RecurrentTransaction("rec1", {
        isCreditCard: true, cardId: "card1", recurrentId: "r", recurrentType: "monthly", recurrentDay: 5,
      }, 40, "Netflix", new Date(2026, 4, 5), "extra"),
    ]),
    creditCardsInvoices: new FakePeriodRepository("creditCardsInvoices", CreditCardInvoice, [
      new CreditCardInvoice("inv1", "card1", new Date(2026, 5, 1), 2026, 6, 80),
    ]),
    aiCalls: new FakeAiCallsRepository("aiCalls", Object),
    user: {
      getUserData: vi.fn(async () => ({ onboardingDone: true })),
      updateUserData: vi.fn(async () => {}),
    },
  };
  return { ...fakes, asRepositories: fakes as unknown as Repositories };
}
