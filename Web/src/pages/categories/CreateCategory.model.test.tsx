import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";

import { Category } from "@models";
import { useCreateCategoryModel } from "./CreateCategory.model";

const { store } = vi.hoisted(() => ({ store: {} as any }));
vi.mock("@repositories", () => ({ default: () => store, waitUntilReady: async () => undefined }));

const home = new Category("home", "Casa");
const rent = new Category("rent", "Aluguel", "", "", "home");
const set = vi.fn(async () => undefined);
beforeEach(() => {
  set.mockClear();
  const all = [home, rent, Object.assign(new Category("gone", "Antiga"), { _deletedAt: new Date() })];
  store.categories = {
    getCache: () => all.filter((category) => !category._deletedAt),
    getAllRoots: () => [{ ...home, children: [rent] }],
    getLocalById: (id: string) => all.find((category) => category.id === id),
    set,
  };
});

function open(id: string) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <MemoryRouter initialEntries={[`/categories/${id}`]}><Routes>
      <Route path="/categories/:id" element={children} />
      <Route path="*" element={null} />
    </Routes></MemoryRouter>
  );
  return renderHook(useCreateCategoryModel, { wrapper }).result;
}
const form = { name: "Novo nome", icon: "folder", color: "#000000", parentCategory: "" };

it("does not let a category with subcategories become one", async () => {
  const result = open("home");
  await waitFor(() => expect(result.current.hasChildren).toBe(true));
});

it("changes nothing of a category that the app uses, nor nests under it", async () => {
  const invoice = new Category("fatura", "Fatura Cartão de Crédito");
  store.categories.getLocalById = () => invoice;
  store.categories.getAllRoots = () => [{ ...invoice, children: [] }, { ...home, children: [rent] }];
  const result = open("fatura");
  await waitFor(() => expect(result.current.watch("name")).toBe(invoice.name));
  expect(result.current.isInternal).toBe(true);
  expect(result.current.deletion).toBeUndefined();
  await act(async () => result.current.onSubmit(form));
  expect(set).not.toHaveBeenCalled();

  const other = open("home");
  await waitFor(() => expect(other.current.categories.map(({ value }) => value)).toEqual([]));
});

it("saves nothing over a category that was deleted", async () => {
  const result = open("gone");
  await act(async () => result.current?.onSubmit(form));
  expect(set).not.toHaveBeenCalled();
});
