import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { Toaster } from "@components/ui/toaster";
import DeleteRecord from "@layouts/transactions/DeleteRecord";
import { Account, AccountsRegistry, Category, CreditCardRegistry, RegistryType, TransferTransaction } from "@models";
import { useDeleteRecord } from "./hooks/useDeleteRecord";
import type { DeletionKind } from "./models/deletion";
import { DeletionService } from "../../data/service/DeletionService";

const store = vi.hoisted(() => ({} as any));
vi.mock("@services", async () => {
  const { DeletionService } = await import("../../data/service/DeletionService");
  return { getServices: () => ({ deletion: new DeletionService(store) }) };
});

/** Enough of a repository: soft deletion, restore and, for the period ones, a walk. */
function repository(items: any[] = [], { complete = true } = {}) {
  const byId = new Map(items.map((item) => [item.id, item]));
  const active = () => [...byId.values()].filter((item) => !item._deletedAt);
  return {
    byId,
    waitUntilReady: vi.fn(async () => undefined),
    getCache: active,
    getLocalById: (id: string) => byId.get(id),
    deleteMany: vi.fn(async (ids: string[]) => { ids.forEach((id) => { byId.get(id)._deletedAt = new Date(); }); return "synced"; }),
    restore: vi.fn(async (ids: string[]) => { ids.forEach((id) => { delete byId.get(id)._deletedAt; }); return "synced"; }),
    set: vi.fn(async () => undefined),
    walk: vi.fn(async (_: unknown, visit: (part: any[]) => unknown) => { await visit(active()); return { complete }; }),
  };
}
/** Accounts, cards, categories and recurrences are whole in memory. */
function memoryRepository(items: any[] = []) {
  const { walk: _, ...rest } = repository(items);
  return rest;
}

function setup(records: {
  entries?: any[]; cardEntries?: any[]; accounts?: any[]; categories?: any[]; recurrences?: any[]; complete?: boolean;
} = {}) {
  const { entries = [], cardEntries = [], complete = true } = records;
  const accountTransactions = Object.assign(repository(entries, { complete }), {
    loadById: async (id: string) => accountTransactions.byId.get(id),
    loadTransferLegs: async (leg: TransferTransaction) =>
      [...accountTransactions.byId.values()].filter((item) => item.transfer?.transferId === leg.transfer.transferId),
  });
  const creditCardsTransactions = Object.assign(repository(cardEntries, { complete }), {
    loadById: async (id: string) => creditCardsTransactions.byId.get(id),
  });
  Object.assign(store, {
    accountTransactions,
    creditCardsTransactions,
    creditCardsInvoices: repository([], { complete }),
    accounts: memoryRepository(records.accounts),
    categories: memoryRepository(records.categories),
    recurrentTransactions: memoryRepository(records.recurrences),
    creditCards: memoryRepository(),
  });
  return store;
}

const entry = (id: string, categoryId?: string) =>
  new AccountsRegistry(id, RegistryType.ACCOUNT, "acc", -10, "Uber", new Date(2026, 0, 5), true, [], categoryId);
const installment = (number: number) => new CreditCardRegistry(
  "p" + number, "card", number, 2026, new Date(2026, 0, 5), "TV", 100, [], undefined, undefined, undefined,
  { groupId: "purchase", number, total: 3 },
);
const transfer = () => new TransferTransaction(
  "", { transferId: "t", sourceAccountId: "acc", targetAccountId: "other" }, "acc", new Date(2026, 0, 5), "Reserva", 50, [],
).toTuple().map((leg, index) => Object.assign(leg, { id: "leg" + index }));

const onDeleted = vi.fn();
function Screen({ kind, id }: { kind: DeletionKind; id: string }) {
  return (
    <>
      <DeleteRecord model={useDeleteRecord(kind, id, onDeleted)} />
      <Toaster />
    </>
  );
}
const click = (element: HTMLElement) => act(async () => { fireEvent.click(element); });
const button = (name: string) => screen.getByRole("button", { name });

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  onDeleted.mockClear();
});

describe("deleting from a screen", () => {
  async function open(kind: DeletionKind = "accountEntry", id = "a") {
    render(<Screen kind={kind} id={id} />);
    await click(button(Lang.recordDeletion.actions[kind]));
  }

  it("asks first, deletes once on a double click and restores the same record", async () => {
    const { accountTransactions } = setup({ entries: [entry("a")] });
    await open();
    expect(screen.getByText(Lang.recordDeletion.undoHint)).toBeInTheDocument();
    expect(accountTransactions.deleteMany).not.toHaveBeenCalled();

    const confirm = button(Lang.recordDeletion.confirm);
    await act(async () => { fireEvent.click(confirm); fireEvent.click(confirm); });
    expect(accountTransactions.deleteMany).toHaveBeenCalledTimes(1);
    expect(accountTransactions.deleteMany).toHaveBeenCalledWith(["a"]);
    expect(onDeleted).toHaveBeenCalledTimes(1);

    await click(button(Lang.recordDeletion.undo));
    expect(accountTransactions.restore).toHaveBeenCalledWith(["a"]);
    expect(accountTransactions.getCache().map((item: { id: string }) => item.id)).toEqual(["a"]);
  });

  it("says when the deletion is waiting for a connection", async () => {
    const { accountTransactions } = setup({ entries: [entry("a")] });
    accountTransactions.deleteMany.mockResolvedValueOnce("pending");
    await open();
    await click(button(Lang.recordDeletion.confirm));
    expect(screen.getAllByText(Lang.recordDeletion.pending).length).toBeGreaterThan(0);
  });

  it("keeps the question open and says so when the server refuses", async () => {
    const { accountTransactions } = setup({ entries: [entry("a")] });
    accountTransactions.deleteMany.mockRejectedValueOnce(new Error("permission-denied"));
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await open();
    await click(button(Lang.recordDeletion.confirm));
    expect(screen.getByRole("alert")).toHaveTextContent(Lang.recordDeletion.deleteFailed);
    expect(onDeleted).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it("does not delete a record that changed while the question was open", async () => {
    const { accountTransactions } = setup({ entries: [entry("a")] });
    await open();
    accountTransactions.byId.get("a").value = -999;
    await click(button(Lang.recordDeletion.confirm));
    expect(accountTransactions.deleteMany).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(Lang.recordDeletion.changed);
    await click(button(Lang.recordDeletion.confirm));
    expect(accountTransactions.deleteMany).toHaveBeenCalledWith(["a"]);
  });

  it("deletes both sides of a transfer in one write", async () => {
    const { accountTransactions } = setup({ entries: transfer() });
    await open("transfer", "leg1");
    await click(button(Lang.recordDeletion.confirm));
    expect(accountTransactions.deleteMany.mock.calls).toEqual([[["leg0", "leg1"]]]);
  });

  it("offers only this installment or the whole purchase, saying how many", async () => {
    const { creditCardsTransactions } = setup({ cardEntries: [1, 2, 3].map(installment) });
    await open("cardEntry", "p2");
    expect(screen.getByLabelText(Lang.recordDeletion.onlyThis(2, 3))).toBeChecked();
    await click(screen.getByLabelText(Lang.recordDeletion.wholePurchase(3)));
    await click(button(Lang.recordDeletion.confirm));
    expect(creditCardsTransactions.deleteMany).toHaveBeenCalledWith(["p1", "p2", "p3"]);
    await click(button(Lang.recordDeletion.undo));
    expect(creditCardsTransactions.restore).toHaveBeenCalledWith(["p1", "p2", "p3"]);
  });

  it("explains why an account with entries stays, and offers to archive it", async () => {
    const account = new Account("acc", "Conta", 0, "bank", "current" as never);
    const { accounts } = setup({ accounts: [account], entries: [entry("a"), entry("b")] });
    await open("account", "acc");
    expect(screen.getByText(Lang.recordDeletion.links.accountTransactions(2))).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: Lang.recordDeletion.confirm })).toBeNull();
    await click(button(Lang.recordDeletion.archive));
    expect(accounts.set).toHaveBeenCalledWith({ id: "acc", archived: true }, true);
    expect(accounts.deleteMany).not.toHaveBeenCalled();
  });
});

describe("a card with entries", () => {
  it("stays, and can be archived from the same dialog", async () => {
    const { creditCards } = setup({ cardEntries: [installment(1)] });
    creditCards.getLocalById = () => ({ id: "card", name: "Cartão" });
    creditCards.set = vi.fn(async () => undefined);
    render(<Screen kind="creditCard" id="card" />);
    await click(button(Lang.recordDeletion.actions.creditCard));
    await click(button(Lang.recordDeletion.archiveCard));
    expect(creditCards.set).toHaveBeenCalledWith({ id: "card", archived: true }, true);
  });
});

describe("planDeletion", () => {
  const reason = async (kind: DeletionKind, id: string) => {
    const plan = await new DeletionService(store).plan(kind, id);
    return plan.status === "blocked" ? plan.reason : plan.status;
  };

  it("never deletes one side of a transfer", async () => {
    const [first, second] = transfer();
    const unlinked = Object.assign(entry("imported"), { type: RegistryType.TRANSFER });
    setup({ entries: [first, unlinked] });
    expect(await reason("accountEntry", first.id)).toBe("transferSide");
    expect(await reason("transfer", first.id)).toBe("incompleteTransfer");
    expect(await reason("transfer", unlinked.id)).toBe("incompleteTransfer");
    setup({ entries: [first, Object.assign(second, { _deletedAt: new Date() })] });
    expect(await reason("transfer", first.id)).toBe("incompleteTransfer");
  });

  it("does not offer the whole purchase when installments may be missing", async () => {
    setup({ cardEntries: [installment(1), installment(2)], complete: false });
    const plan = await new DeletionService(store).plan("cardEntry", "p1");
    expect(plan).toMatchObject({ status: "ready", purchaseUnknown: true, options: [{ scope: "one", ids: ["p1"] }] });
  });

  it("refuses what it cannot read or no longer exists", async () => {
    setup({ entries: [Object.assign(entry("secret"), { encrypted: 2 }), Object.assign(entry("gone"), { _deletedAt: new Date() })] });
    expect(await reason("accountEntry", "secret")).toBe("unreadable");
    expect(await reason("accountEntry", "gone")).toBe("missing");
  });

  it("deletes a category only when nothing uses it and the whole history was seen", async () => {
    const categories = [new Category("food", "Comida"), new Category("sub", "Lanches", "", "", "food"), new Category("free", "Livre"), new Category("transfer", "Transferência")];
    setup({ categories, entries: [entry("a", "sub")] });
    expect(await reason("category", "transfer")).toBe("internalCategory");
    expect(await reason("category", "food")).toBe("subcategories");
    expect(await reason("category", "sub")).toBe("linked");
    expect(await reason("category", "free")).toBe("ready");
    setup({ categories, complete: false });
    expect(await reason("category", "free")).toBe("incompleteHistory");
  });
});
