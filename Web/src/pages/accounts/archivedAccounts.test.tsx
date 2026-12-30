import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";

import AccountsList, { ToEditAccountRoute } from "@layouts/accounts/AccountsList";
import { buildAccountOptions } from "./accountOptions";
import { useAccountsListModel } from "./AccountsList.model";

const { store } = vi.hoisted(() => ({ store: {} as any }));
vi.mock("@repositories", () => ({ default: () => store, waitUntilReady: async () => undefined, waitUntilLocal: async () => undefined }));
vi.mock("@services", () => ({ getServices: () => ({ balance: { watch: () => () => undefined, prepareLocal: () => undefined } }) }));

const account = (id: string, archived: boolean) => ({ id, name: id, archived, bank: {} });
beforeEach(() => {
  const all = [account("active", false), account("old", true)];
  store.accounts = {
    getCacheWithBank: (showArchived?: boolean) => all.filter((item) => showArchived || !item.archived),
    getCache: () => all,
    addUpdatedEventListenner: () => () => undefined,
    hasSyncedOnce: true,
    set: vi.fn(async () => undefined),
  };
});

it("offers an archived account only to the entry that already uses it", () => {
  expect(buildAccountOptions().map(({ value }) => value)).toEqual(["active"]);
  expect(buildAccountOptions(["old"]).map(({ value }) => value)).toEqual(["active", "old"]);
});

it("opens each account with a real button and never nests one button in another", async () => {
  (globalThis as any).CurrentLangInfo = { short: "pt-BR" };
  const navigate = vi.fn();
  render(<AccountsList model={{
    navigate, accounts: [{ id: "old", name: "old", bank: "Banco", balance: 1, color: "#000", archived: true }],
    status: "known", balanceStatus: "current", hasArchived: true, showArchived: true, setShowArchived: vi.fn(), unarchive: vi.fn(),
  }} />);
  const open = screen.getByRole("button", { name: "old" });
  open.focus();
  expect(document.activeElement).toBe(open);
  expect(document.querySelector("button button")).toBeNull();
  fireEvent.click(open);
  expect(navigate).toHaveBeenCalledWith(new ToEditAccountRoute("old"));
});

it("lists archived accounts on request and unarchives them", async () => {
  const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter>{children}</MemoryRouter>;
  const { result } = renderHook(useAccountsListModel, { wrapper });
  await act(async () => undefined);
  expect(result.current.hasArchived).toBe(true);
  expect(result.current.accounts.map(({ id }) => id)).toEqual(["active"]);

  act(() => result.current.setShowArchived(true));
  expect(result.current.accounts.map(({ id }) => id)).toEqual(["active", "old"]);

  await act(async () => result.current.unarchive("old"));
  expect(store.accounts.set).toHaveBeenCalledWith({ id: "old", archived: false }, true);
});
