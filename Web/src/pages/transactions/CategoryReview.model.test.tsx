import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { AccountsRegistry, Category, CreditCardRegistry, RegistryType } from "@models";
import CategoryReviewPage from "./CategoryReview.page";

const store = vi.hoisted(() => ({} as any));
const ready = vi.hoisted(() => vi.fn());
vi.mock("@repositories", () => ({ default: () => store, waitUntilReady: ready, getCurrentRepositoryUserId: () => null }));
vi.mock("@services", async () => {
  const { CategorizationService } = await import("../../data/service/CategorizationService");
  return { getServices: () => ({ categorization: new CategorizationService(store as any, { score: async () => new Map() }) }) };
});

const entry = (id: string, description: string, day?: number, categoryId?: string) =>
  new AccountsRegistry(id, RegistryType.ACCOUNT, "acc", -10, description, (day && new Date(2026, 0, day)) as Date, true, [], categoryId);
const walkLocal = async function (this: { getCache: () => unknown[] }, _: unknown, visit: (items: unknown[]) => void) {
  visit(this.getCache());
  return { complete: true };
};
const removed = Object.assign(new Category("old", "Antiga"), { _deletedAt: new Date() });

function Timeline() {
  return <p>timeline{useLocation().search}</p>;
}
async function open() {
  render(
    <MemoryRouter initialEntries={["/timeline/uncategorized?month=2026-01"]}><Routes>
      <Route path="/timeline/uncategorized" element={<CategoryReviewPage />} />
      <Route path="/timeline" element={<Timeline />} />
    </Routes></MemoryRouter>
  );
  await waitFor(() => expect(screen.queryByLabelText(Lang.commons.loading)).toBeNull());
}
const click = (name: string) => act(async () => { fireEvent.click(screen.getByRole("button", { name })); });
const picker = () => screen.getByRole("combobox");

beforeEach(() => {
  // The category list needs both, and jsdom has neither.
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => undefined;
  (globalThis as any).CurrentLangInfo = { short: "pt-BR" };
  ready.mockReset().mockResolvedValue(undefined);
  const active = [new Category("ride", "Transporte"), new Category("fun", "Rolês")];
  store.categories = { waitUntilReady: async () => undefined, getCache: (deleted?: boolean) => (deleted ? [...active, removed] : active) };
  store.accounts = { getLocalById: () => ({ name: "Conta" }) };
  store.creditCards = { getLocalById: () => ({ name: "Cartão" }) };
  store.accountTransactions = {
    walkLocal,
    saveAll: vi.fn(async () => "synced"),
    getCache: () => [
      entry("new", "Uber", 9), entry("lost", "QUIOSQUE 1", 8, "old"), entry("again", "QUIOSQUE 2"), entry("done", "Uber", 7, "ride"),
      Object.assign(entry("transfer", "Para poupança", 10), { type: RegistryType.TRANSFER }),
    ],
  };
  store.creditCardsTransactions = {
    walkLocal,
    saveAll: vi.fn(async () => "synced"),
    getCache: () => [new CreditCardRegistry("card", "c", 1, 2026, new Date(2026, 0, 6), "ZZZ", 25)],
  };
});

it("reviews every entry: confirms, chooses, learns and skips, saving only the category", async () => {
  await open();
  expect(screen.getByText("1 de 4")).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Uber" })).toBeInTheDocument();
  expect(picker()).toHaveTextContent("Transporte");
  await click("Confirmar");
  expect(store.accountTransactions.saveAll).toHaveBeenLastCalledWith([{ id: "new", categoryId: "ride" }], { merge: true });

  // The category of this entry was deleted.
  expect(screen.getByRole("heading", { name: "QUIOSQUE 1" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Confirmar" })).toBeDisabled();
  await act(async () => { fireEvent.click(picker()); });
  await act(async () => { fireEvent.click(screen.getByRole("option", { name: "Rolês" })); });
  await click("Confirmar");
  expect(store.accountTransactions.saveAll).toHaveBeenLastCalledWith([{ id: "lost", categoryId: "fun" }], { merge: true });

  expect(screen.getByRole("heading", { name: "ZZZ" })).toBeInTheDocument();
  expect(screen.getByText("-R$ 25,00".replace(" ", "\u00a0"), { normalizer: (text) => text })).toBeInTheDocument();
  await click("Pular");
  expect(store.creditCardsTransactions.saveAll).not.toHaveBeenCalled();

  expect(screen.getByText(/Sem data/)).toBeInTheDocument();
  expect(picker()).toHaveTextContent("Rolês");
  await click("Confirmar");

  expect(screen.getByText("Com categoria: 3. Pulados: 1.")).toBeInTheDocument();
});

it("keeps the entry on screen when saving fails, and saves once per double click", async () => {
  store.accountTransactions.saveAll.mockRejectedValueOnce(new Error("denied"));
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  await open();
  await click("Confirmar");
  expect(screen.getByRole("alert")).toHaveTextContent(Lang.categoryReview.saveError);
  expect(screen.getByRole("heading", { name: "Uber" })).toBeInTheDocument();
  log.mockRestore();

  const confirm = screen.getByRole("button", { name: "Confirmar" });
  await act(async () => { fireEvent.click(confirm); fireEvent.click(confirm); });
  expect(store.accountTransactions.saveAll).toHaveBeenCalledTimes(2);
  expect(screen.getByText("2 de 4")).toBeInTheDocument();
});

it("explains a loading failure and an empty list, and returns to the same timeline", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  ready.mockRejectedValue(new Error("offline"));
  await open();
  expect(screen.getByText(Lang.categoryReview.loadError)).toBeInTheDocument();
  log.mockRestore();

  ready.mockResolvedValue(undefined);
  store.accountTransactions.getCache = () => [];
  store.creditCardsTransactions.getCache = () => [];
  await click(Lang.categoryReview.tryAgain);
  expect(screen.getByText(Lang.categoryReview.empty)).toBeInTheDocument();
  await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: Lang.categoryReview.backToTimeline })[1]); });
  expect(screen.getByText("timeline?month=2026-01")).toBeInTheDocument();
});
