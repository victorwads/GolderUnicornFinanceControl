import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { expect, it, vi } from "vitest";

import { Account } from "@models";
import CreateBankAccount from "@layouts/accounts/CreateBankAccount";

const account = new Account("acc", "Conta antiga", null as unknown as number, "bank");
vi.mock("@repositories", () => ({
  waitUntilReady: async () => undefined,
  default: () => ({ banks: { getCache: () => [] }, accounts: { getLocalById: () => account } }),
}));

import { useCreateBankAccountModel } from "./CreateBankAccount.model";

vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
const Screen = () => <CreateBankAccount model={useCreateBankAccountModel()} />;

it("opens an account whose initial balance was saved as null", async () => {
  render(<MemoryRouter initialEntries={["/accounts/acc"]}><Routes><Route path="/accounts/:id" element={<Screen />} /></Routes></MemoryRouter>);
  await waitFor(() => expect(screen.getByDisplayValue("Conta antiga")).toBeTruthy());
  expect(screen.getByDisplayValue("0,00")).toBeTruthy();
});
