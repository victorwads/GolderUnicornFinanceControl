/**
 * What the entry forms read from the history, with the real repositories over a fake Firestore:
 * creating reads no entry and editing reads only the ones it shows.
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { webcrypto } from "crypto";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useAccountTransactionModel } from "@pages/accounts/AddAccountTransaction.model";
import { useAddCreditCardTransactionModel } from "@pages/credit-cards/AddCreditCardTransaction.model";
import AccountTransactionsRepository from "../../data/repositories/AccountTransactionsRepository";
import BalanceCacheRepository from "../../data/repositories/BalanceCacheRepository";
import CreditCardsRegistryRepository from "../../data/repositories/CreditCardsRegistryRepository";
import { FakeFirestore } from "../../data/repositories/testing/fakeFirestore";
import Encryptor from "../../data/crypt/Encryptor";
import { useCreateTransferModel } from "./CreateTransfer.model";

const holder = vi.hoisted(() => ({ fake: null as any, documents: [] as string[], store: {} as any }));

vi.mock("firebase/firestore", async (original) => {
  const names = ["getFirestore", "collection", "doc", "where", "or", "query", "getDocs", "getDocsFromCache", "getDoc",
    "getDocFromCache", "getCountFromServer", "setDoc", "deleteDoc", "writeBatch", "onSnapshot", "runTransaction", "and", "limit",
    "orderBy"];
  return {
    ...(await original<object>()),
    ...Object.fromEntries(names.map((name) => [name, (...args: any[]) => holder.fake.api[name](...args)])),
  };
});
vi.mock("../../data/repositories/ResourcesUseRepositoryShared", () => ({ addResourceUse: vi.fn() }));
vi.mock("../../data/repositories", () => ({ default: () => holder.store }));
vi.mock("@services", async () => {
  const { TransferService, isTransfer, withChanges } = await import("../../data/service/TransferService");
  return { isTransfer, withChanges, getServices: () => ({ transfers: new TransferService(holder.store.accountTransactions) }) };
});
vi.mock("@repositories", () => ({
  default: () => holder.store,
  /** As the real one: waiting for a collection reads it whole. */
  waitUntilReady: async (...names: string[]) => { await Promise.all(names.map((name) => holder.store[name]?.waitUntilReady?.())); },
}));

/** Each kind of entry in its own month, so that one read cannot bring the others along. */
const OLD = new Date("2018-06-10T12:00:00");
const PURCHASE_DATE = new Date("2019-03-10T12:00:00");
const TRANSFER_DATE = new Date("2020-01-10T12:00:00");
/** Every document read from the two collections of entries, wherever it came from. */
const entriesRead = () => holder.documents.filter((path) => /Registries\//.test(path));

/** Wraps the reads of the fake to note which documents each one returns. */
function countReads(fake: FakeFirestore) {
  const api = fake.api as any;
  for (const name of ["getDocs", "getDocsFromCache", "getDoc", "getDocFromCache"]) {
    const read = api[name];
    api[name] = async (ref: any) => {
      const result = await read(ref);
      if (result.docs) holder.documents.push(...result.docs.map((document: any) => `${ref.path}/${document.id}`));
      else if (result.exists()) holder.documents.push(ref.path);
      return result;
    };
  }
}

beforeEach(async () => {
  if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
  localStorage.clear();
  const fake = holder.fake = new FakeFirestore();
  countReads(fake);
  const encryptor = new Encryptor(1);
  await encryptor.initWithPass("u", true);
  await encryptor.initWithPass("password");

  const put = async (path: string, content: object) =>
    fake.remoteSet(`Users/u/${path}`, await encryptor.encrypt({ date: OLD, _updatedAt: OLD, ...content }));
  const leg = (accountId: string, value: number) => ({
    date: TRANSFER_DATE, type: "transfer", accountId, value, description: "Reserva", paid: true, tags: [], categoryId: "transfer",
    transfer: { transferId: "t", sourceAccountId: "a", targetAccountId: "b" },
  });
  for (let index = 0; index < 20; index++) {
    await put(`AccountsRegistries/old${index}`, { accountId: "a", value: -1, description: "Antigo" });
    await put(`CreditCardRegistries/old${index}`, { cardId: "card", value: 1, description: "Antigo", month: 1, year: 2020 });
  }
  await put("AccountsRegistries/entry", { accountId: "a", value: -10, description: "Mercado", date: PURCHASE_DATE });
  await put("AccountsRegistries/out", leg("a", -50));
  await put("AccountsRegistries/in", leg("b", 50));
  await put("CreditCardRegistries/purchase", { cardId: "card", value: 30, description: "Livro", month: 4, year: 2019, date: PURCHASE_DATE });

  const open = async <T extends AccountTransactionsRepository | CreditCardsRegistryRepository>(repository: T) => {
    repository.config(encryptor);
    await repository.reset("u");
    return repository;
  };
  const named = ["a", "b"].map((id) => ({ id, name: id, bank: {} }));
  const card = { id: "card", name: "Cartão", closingDay: 10, dueDay: 20, bank: {} };
  Object.assign(holder.store, {
    accounts: { getCacheWithBank: () => named },
    creditCards: { getCacheWithBank: () => [card], getLocalById: () => card },
    categories: { getCache: () => [] },
    accountTransactions: await open(new AccountTransactionsRepository(new BalanceCacheRepository("u", encryptor))),
    creditCardsTransactions: await open(new CreditCardsRegistryRepository(new BalanceCacheRepository("u", encryptor))),
  });
  holder.documents.length = 0;
});
afterEach(() => { vi.restoreAllMocks(); });

function open<T>(model: () => T, path: string, pattern = path) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <MemoryRouter initialEntries={[path]}><Routes>
      <Route path={pattern} element={children} />
      <Route path="*" element={null} />
    </Routes></MemoryRouter>
  );
  return renderHook(model, { wrapper }).result;
}
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));
const names = () => [...new Set(entriesRead().map((path) => path.split("/").pop()))].sort();

type Form = { accounts?: unknown[]; cards?: unknown[] };


describe("reads of the history made by the entry forms", () => {
  it.each([
    ["account entry", useAccountTransactionModel, "/entry/account/expense/create"],
    ["card entry", useAddCreditCardTransactionModel, "/entry/credit/create"],
    ["transfer", useCreateTransferModel, "/entry/transfer/create"],
  ] as [string, () => Form, string][])("opening a new %s reads no entry", async (_, model, path) => {
    const result = open(model, path);
    // The selector being filled tells that the form did load
    await waitFor(() => expect((result.current.accounts ?? result.current.cards)!.length).toBeGreaterThan(0));
    await settle();
    expect(entriesRead()).toEqual([]);
  });

  it("editing an account entry reads only that entry", async () => {
    const result = open(useAccountTransactionModel, "/entry/account/entry", "/entry/account/:id");
    await waitFor(() => expect(result.current.watch("description")).toBe("Mercado"));
    // And the newest one, to know from when to ask for changes
    expect(names()).toEqual(["entry", "old0"]);
  });

  it("editing a card entry reads only that entry", async () => {
    const result = open(useAddCreditCardTransactionModel, "/entry/credit/purchase", "/entry/credit/:id");
    await waitFor(() => expect(result.current.watch("description")).toBe("Livro"));
    // And the newest one, to know from when to ask for changes
    expect(names()).toEqual(["old0", "purchase"]);
  });

  it("tells apart being offline without the entry from the entry not existing, and tries again", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    holder.fake.online = false;
    const result = open(useAccountTransactionModel, "/entry/account/entry", "/entry/account/:id");
    await waitFor(() => expect(result.current.opening?.state).toBe("offline"));

    online.mockReturnValue(true);
    holder.fake.online = true;
    act(() => result.current.opening!.retry());
    await waitFor(() => expect(result.current.opening).toBeUndefined());
    expect(result.current.watch("description")).toBe("Mercado");

    const gone = open(useAccountTransactionModel, "/entry/account/gone", "/entry/account/:id");
    await waitFor(() => expect(gone.current.opening?.state).toBe("missing"));
  });

  it("editing a transfer reads its two sides, not the history", async () => {
    const result = open(useCreateTransferModel, "/entry/transfer/out", "/entry/transfer/:id");
    await waitFor(() => expect(result.current.watch("amount")).toBe(50));
    expect(result.current.warning).toBeUndefined();
    // And the newest one, to know from when to ask for changes
    expect(names()).toEqual(["in", "old0", "out"]);
  });
});
