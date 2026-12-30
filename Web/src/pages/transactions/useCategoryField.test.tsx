import { act, fireEvent, render, screen } from "@testing-library/react";
import { useForm } from "react-hook-form";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import CategoryField from "@layouts/transactions/CategoryField";
import { AccountsRegistry, Category, RegistryType } from "@models";
import { useCategoryField } from "./useCategoryField";

const store = vi.hoisted(() => ({} as any));
vi.mock("@repositories", () => ({ default: () => store, waitUntilReady: async () => undefined, getCurrentRepositoryUserId: () => null }));
vi.mock("@services", async () => {
  const { CategorizationService } = await import("../../data/service/CategorizationService");
  return { getServices: () => ({ categorization: new CategorizationService(store as any, { score: async () => new Map() }) }) };
});

const history = (items: AccountsRegistry[]) => ({
  walkLocal: async (_: unknown, visit: (part: AccountsRegistry[]) => void) => { visit(items); return { complete: true }; },
});
const options = [{ label: "Transporte", value: "ride" }, { label: "Mercado", value: "market" }];
let category = "";

function Form() {
  const { register, watch, setValue } = useForm({ defaultValues: { description: "", amount: 0, category: "" } });
  const field = useCategoryField({ watch, setValue, direction: "expense" });
  category = watch("category");
  return (
    <>
      <input aria-label="description" {...register("description")} />
      <CategoryField options={options} value={category} onChange={(value) => field.setValue("category", value)} suggestion={field.categorySuggestion} />
    </>
  );
}

async function type(description: string) {
  fireEvent.change(screen.getByLabelText("description"), { target: { value: description } });
  await act(() => vi.advanceTimersByTimeAsync(300));
}
const offer = () => screen.queryByRole("button", { name: /Usar sugestão/ });

beforeEach(() => {
  vi.useFakeTimers();
  store.categories = { waitUntilReady: async () => undefined, getCache: () => [new Category("ride", "Transporte"), new Category("market", "Mercado")] };
  store.accountTransactions = history([]);
  store.creditCardsTransactions = history([]);
  render(<Form />);
});
afterEach(() => { vi.useRealTimers(); });

it("fills a confident suggestion, says so and lets the user clear it", async () => {
  await type("Uber");
  expect(category).toBe("ride");
  expect(screen.getByText(Lang.categorySuggestion.autoFilled)).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Limpar: Transporte" }));
  await act(() => vi.advanceTimersByTimeAsync(300));
  expect(category).toBe("");
  expect(screen.getByRole("combobox", { name: Lang.registry.category })).toBe(document.activeElement);
  expect(offer()).toHaveTextContent("Transporte");
});

it("offers an uncertain suggestion and accepts it with one click", async () => {
  await type("PIX uber");
  expect(category).toBe("");
  fireEvent.click(offer()!);
  expect(category).toBe("ride");
  expect(offer()).toBeNull();
  expect(screen.queryByText(Lang.categorySuggestion.autoFilled)).toBeNull();

  await type("Carrefour");
  expect(category).toBe("ride");
});

it("offers nothing when the merchant is unknown", async () => {
  store.accountTransactions = history([new AccountsRegistry("t", RegistryType.TRANSFER, "a", -1, "XPTO", new Date(), true, [], "ride")]);
  await type("XPTO");
  expect(category).toBe("");
  expect(offer()).toBeNull();
});
