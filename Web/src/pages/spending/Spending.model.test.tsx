/**
 * The spending screen over the real repositories and a fake Firestore: a month reads only its own
 * entries and the year is only read when asked.
 */
import { act, render, renderHook, waitFor } from "@testing-library/react";
import { webcrypto } from "crypto";
import type { ReactNode } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { Category } from "@models";
import Spending, { ToCategoryRoute } from "@layouts/spending/Spending";
import AccountTransactionsRepository from "../../data/repositories/AccountTransactionsRepository";
import BalanceCacheRepository from "../../data/repositories/BalanceCacheRepository";
import CreditCardsRegistryRepository from "../../data/repositories/CreditCardsRegistryRepository";
import { FakeFirestore } from "../../data/repositories/testing/fakeFirestore";
import Encryptor from "../../data/crypt/Encryptor";
import { useSpendingModel } from "./Spending.model";

const holder = vi.hoisted(() => ({ fake: null as any, sent: [] as string[], store: {} as any }));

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
vi.mock("@repositories", () => ({
  default: () => holder.store,
  waitUntilReady: async (...names: string[]) => { await Promise.all(names.map((name) => holder.store[name]?.waitUntilReady?.())); },
}));
vi.mock("@services", async () => {
  const { default: Period } = await import("@utils/FinancialMonthPeriod");
  const { SpendingService } = await import("../../data/service/SpendingService");
  const period = new Period(1);
  return { getServices: () => ({
    timeline: { period }, spending: new SpendingService(holder.store.accountTransactions, holder.store.creditCardsTransactions, period),
  }) };
});

/** Entries the server sent, by id. */
const sent = () => [...new Set(holder.sent)].sort();
let location = "";

beforeEach(async () => {
  if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 6, 20, 12) });
  (globalThis as any).CurrentLangInfo = { short: "pt-BR" };
  localStorage.clear();
  const fake = holder.fake = new FakeFirestore();
  const api = fake.api as any;
  const getDocs = api.getDocs;
  api.getDocs = async (ref: any) => {
    const result = await getDocs(ref);
    holder.sent.push(...result.docs.map((document: any) => document.id));
    return result;
  };
  const encryptor = new Encryptor(1);
  await encryptor.initWithPass("u", true);
  await encryptor.initWithPass("password");
  const old = new Date(2020, 0, 1);
  const put = async (path: string, content: object) =>
    fake.remoteSet(`Users/u/${path}`, await encryptor.encrypt({ _updatedAt: old, ...content }));
  const account = (id: string, date: Date, value: number) =>
    put(`AccountsRegistries/${id}`, { date, value, accountId: "a", categoryId: "food", paid: true, type: "account", description: id });
  await account("july", new Date(2026, 6, 2), -10);
  await account("june", new Date(2026, 5, 2), -20);
  await account("january", new Date(2026, 0, 2), -40);
  await account("lastYear", new Date(2025, 11, 2), -80);
  await put("CreditCardRegistries/purchase", { date: new Date(2026, 6, 3), value: 5, cardId: "c", categoryId: "food", month: 8, year: 2026 });

  const open = async <T extends AccountTransactionsRepository | CreditCardsRegistryRepository>(repository: T) => {
    repository.config(encryptor);
    await repository.reset("u");
    return repository;
  };
  Object.assign(holder.store, {
    categories: { getCache: () => [new Category("food", "Comida")] },
    accountTransactions: await open(new AccountTransactionsRepository(new BalanceCacheRepository("u", encryptor))),
    creditCardsTransactions: await open(new CreditCardsRegistryRepository(new BalanceCacheRepository("u", encryptor))),
  });
  holder.sent.length = 0;
});
afterEach(() => { vi.useRealTimers(); });

function Spy() {
  const current = useLocation();
  location = current.pathname + current.search;
  return null;
}
function open() {
  const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter initialEntries={["/spending"]}><Spy />{children}</MemoryRouter>;
  return renderHook(useSpendingModel, { wrapper }).result;
}

const setOnline = (online: boolean) => {
  Object.defineProperty(navigator, "onLine", { value: online, configurable: true });
  if (online) holder.fake.goOnline();
  else holder.fake.online = false;
  window.dispatchEvent(new Event(online ? "online" : "offline"));
};
const textOf = (model: ReturnType<typeof useSpendingModel>) => {
  const { container, unmount } = render(<Spending model={model} />);
  const text = container.textContent!;
  unmount();
  return text;
};

it("shows no total of a month or a year with entries missing, and brings the month when the internet is back", async () => {
  setOnline(false);
  const result = open();
  await waitFor(() => expect(result.current.status).toBe("ready"));
  expect(result.current.areTotalsMissing).toBe(true);
  expect(textOf(result.current)).toContain(Lang.timeline.notOnDevice);
  expect(textOf(result.current)).not.toContain("0,00");

  await act(async () => setOnline(true));
  await waitFor(() => expect(result.current.areTotalsMissing).toBe(false));
  expect(result.current.summary?.spent).toBe(15);

  // The other months of the year are still missing, and are never read without being asked
  setOnline(false);
  act(() => result.current.setView("year"));
  await waitFor(() => expect(result.current.status).toBe("askYear"));
  await act(async () => result.current.calculateYear());
  await waitFor(() => expect(result.current.status).toBe("ready"));
  expect(result.current.areTotalsMissing).toBe(true);
  expect(textOf(result.current)).not.toMatch(/Total[^R]*R\$/);
  holder.sent.length = 0;
  await act(async () => setOnline(true));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
  expect(holder.sent).toEqual([]);
  expect(textOf(result.current)).toContain(Lang.spending.incomplete);
  await act(async () => result.current.retry());
  await waitFor(() => expect(result.current.summary?.spent).toBe(75));
  expect(result.current.areTotalsMissing).toBe(false);
});

it("a new attempt reads only what is missing of the month", async () => {
  const api = holder.fake.api;
  const { getDocs } = api;
  let isRefused = true;
  let queries = 0;
  api.getDocs = async (ref: any) => {
    queries++;
    if (isRefused && ref.path.includes("AccountsRegistries")) throw new Error("refused");
    return getDocs(ref);
  };
  const result = open();
  await waitFor(() => expect(result.current.status).toBe("ready"));
  expect(result.current.areTotalsMissing).toBe(true);
  expect(sent()).toEqual(["purchase"]);
  for (const [refused, expected] of [[true, []], [false, ["july"]]] as const) {
    isRefused = refused;
    holder.sent.length = queries = 0;
    await act(async () => result.current.retry());
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(sent()).toEqual(expected);
    // The missing part, and in each collection what changed recently. While a collection was never answered,
    // the newest document is asked first instead, once for each way its date may be stored
    expect(queries).toBeLessThanOrEqual(4);
  }
  expect(result.current.summary?.spent).toBe(15);
});

it("reads only the month on the screen, and the year when the person asks", async () => {
  const result = open();
  await waitFor(() => expect(result.current.status).toBe("ready"));
  expect(result.current.summary?.spent).toBe(15);
  expect(sent()).toEqual(["july", "purchase"]);

  act(() => result.current.previous());
  await waitFor(() => expect(result.current.summary?.spent).toBe(20));
  expect(sent()).toEqual(["july", "june", "purchase"]);

  act(() => result.current.setView("year"));
  await waitFor(() => expect(result.current.status).toBe("askYear"));
  expect(sent()).toEqual(["july", "june", "purchase"]);

  await act(async () => result.current.calculateYear());
  await waitFor(() => expect(result.current.status).toBe("ready"));
  // The months added up are the direct sum of the year, and nothing of the year before is read
  expect(result.current.summary?.spent).toBe(10 + 5 + 20 + 40);
  expect(sent()).toEqual(["january", "july", "june", "purchase"]);

  act(() => result.current.navigate(new ToCategoryRoute(result.current.items[0])));
  expect(location).toBe("/timeline?categoriesIds=food&timeMode=range&since=2026-01-01&until=2026-12-31");
});
