import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";

import { CreditCard } from "@models";
import CreateCreditCardPage from "./CreateCreditCard.page";
import { useCreateCreditCardModel } from "./CreateCreditCard.model";
import { useCreditCardsListModel } from "./CreditCardsList.model";
import { buildCardOptions } from "./cardOptions";

const { store } = vi.hoisted(() => ({ store: {} as any }));
vi.mock("@repositories", () => ({ default: () => store, waitUntilReady: async () => undefined }));
vi.mock("@services", () => ({ getServices: () => ({ invoices: { watchCurrent: () => () => undefined } }) }));

const active = new CreditCard("ok", "Cartão", 100, "Visa", "acc", 10, 20);
const broken = new CreditCard("bad", "Antigo", 100, "Visa", "acc", 0, 40);
const old = new CreditCard("old", "Guardado", 100, "Visa", "acc", 10, 20, true);
const set = vi.fn(async () => undefined);

beforeEach(() => {
  set.mockClear();
  (globalThis as any).CurrentLangInfo = { short: "pt-BR" };
  // jsdom has neither, and the page uses both
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  window.matchMedia = vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as never;
  const all = [active, broken, old];
  store.creditCards = {
    getCache: () => all,
    getCacheWithBank: () => all.map((card) => ({ ...card, bank: {} })),
    getLocalById: (id: string) => all.find((card) => card.id === id),
    addUpdatedEventListenner: () => () => undefined,
    set,
  };
  store.accounts = { getCacheWithBank: () => [{ id: "acc", name: "Conta", bank: {} }] };
});

function open<T>(model: () => T, path: string, pattern = path) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <MemoryRouter initialEntries={[path]}><Routes>
      <Route path={pattern} element={children} />
      <Route path="*" element={null} />
    </Routes></MemoryRouter>
  );
  return renderHook(model, { wrapper }).result;
}
const form = { name: "Antigo", limit: 100, brand: "Visa", account: "acc", closingDay: 31, dueDay: 7, archived: false };

it("opens a card saved with wrong days, shows the problem and saves only days from 1 to 31", async () => {
  render(
    <MemoryRouter initialEntries={["/creditcards/bad"]}><Routes>
      <Route path="/creditcards/:id" element={<CreateCreditCardPage />} />
    </Routes></MemoryRouter>
  );
  await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(2));
  expect(screen.getByDisplayValue("Antigo")).toBeInTheDocument();

  const result = open(useCreateCreditCardModel, "/creditcards/bad", "/creditcards/:id");
  await waitFor(() => expect(result.current.watch("closingDay")).toBe(0));
  expect(result.current.invoiceExample).toBeUndefined();
  for (const days of [{ closingDay: 0 }, { dueDay: 32 }, { closingDay: 2.5 }, { dueDay: NaN }]) {
    await act(async () => result.current.onSubmit({ ...form, ...days }));
  }
  expect(set).not.toHaveBeenCalled();

  act(() => { result.current.setValue("closingDay", 31); result.current.setValue("dueDay", 7); });
  // Closes on the 31st, or the last day of a shorter month, and is due in the following month
  expect(result.current.invoiceExample!.closing.getDate()).toBeGreaterThanOrEqual(28);
  expect(result.current.invoiceExample!.due.getDate()).toBe(7);
  await act(async () => result.current.onSubmit(form));
  expect(set).toHaveBeenCalledWith(expect.objectContaining({ id: "bad", closingDay: 31, dueDay: 7 }));
});

it("keeps archived cards out of new entries and lists them on request to unarchive", async () => {
  expect(buildCardOptions().map(({ value }) => value)).toEqual(["bad", "ok"]);
  // Sorted by name: Antigo, Cartão, Guardado
  expect(buildCardOptions(["old"]).map(({ value }) => value)).toEqual(["bad", "ok", "old"]);

  const result = open(useCreditCardsListModel, "/creditcards");
  await waitFor(() => expect(result.current.creditCards).toHaveLength(2));
  act(() => result.current.setShowArchived(true));
  expect(result.current.creditCards.map(({ id }) => id)).toContain("old");
  await act(async () => result.current.unarchive("old"));
  expect(set).toHaveBeenCalledWith({ id: "old", archived: false }, true);
});
