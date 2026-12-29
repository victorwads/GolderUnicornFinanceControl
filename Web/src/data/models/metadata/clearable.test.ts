import { describe, expect, it, vi } from "vitest";

vi.mock("@configs", () => ({ getCurrentUser: () => null }));
vi.mock("@repositories", () => ({ default: vi.fn() }));

import {
  Account, AccountsRegistry, Category, CreditCard, CreditCardRegistry, INTERNAL_CATEGORY_IDS, InvoiceTransaction, RecurrentTransaction,
  TransferTransaction,
} from "@models";
import { createRepositories } from "../../../features/assistant/tools/testRepositories";

const models: [string, any, string, string[]][] = [
  ["Account", Account.metadata, "acc1", ["color"]],
  ["Category", Category.metadata, "lunch", ["parentId"]],
  ["CreditCard", CreditCard.metadata, "card1", ["accountId"]],
  ["AccountsRegistry", AccountsRegistry.metadata, "tx1", ["categoryId", "observation"]],
  ["CreditCardRegistry", CreditCardRegistry.metadata, "ctx1", ["categoryId", "observation"]],
  ["RecurrentTransaction", RecurrentTransaction.metadata2, "rec1", ["observation"]],
];

describe.each(models)("null in %s", (_, { aiToolCreator, from }, id, clearable) => {
  it("is accepted only in the declared fields", () => {
    expect(aiToolCreator.clearable).toEqual(clearable);
    for (const field of Object.keys(aiToolCreator.properties)) {
      const result = from({ id, [field]: null }, createRepositories().asRepositories, true);
      expect([field, result.success]).toEqual([field, clearable.includes(field)]);
      if (result.success) expect(result.result).toEqual({ [field]: null });
    }
  });
});

it("creates an account with a balance even when none is given", () => {
  const result = Account.metadata.from({ name: "Nova", bankId: "bank1", type: "CURRENT" } as any, createRepositories().asRepositories);
  expect(result).toMatchObject({ success: true, result: { initialBalance: 0 } });
});

describe("internal categories", () => {
  it("are the ones the app gives to transfers and invoices", () => {
    expect([...INTERNAL_CATEGORY_IDS].sort()).toEqual([InvoiceTransaction.categoryId, TransferTransaction.categoryId].sort());
  });
});
