import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.TZ = "America/Sao_Paulo";
vi.mock("@configs", () => ({ getCurrentUser: () => null }));
vi.mock("@repositories", () => ({ default: vi.fn() }));

import { AccountsRegistry, Category, RegistryType } from "@models";
import { AssistantTools } from "./AssistantToolsDefinition";
import { createRepositories } from "./testRepositories";

let repos: ReturnType<typeof createRepositories>;
let tools: AssistantTools;
const search = (domain: string, params: Record<string, unknown>) => tools.execute("search_id_in_domain", { domain, ...params }) as Promise<any>;
const ids = async (domain: string, params: Record<string, unknown>) => (await search(domain, params)).result.map(({ id }: any) => id);

beforeEach(() => {
  repos = createRepositories();
  for (let month = 0; month < 12; month++) {
    repos.accountTransactions.put(new AccountsRegistry(
      `uber${month + 1}`, RegistryType.ACCOUNT, month % 2 ? "acc2" : "acc1", -10 * (month + 1), "Uber", new Date(2026, month, 5, 23, 30), true, [], "extra"
    ));
  }
  tools = new AssistantTools(repos.asRepositories);
});

describe("exact filters", () => {
  it("finds the record of the requested month", async () => {
    expect(await ids("accountTransactions", { query: "Uber", from: "2026-12-01", to: "2026-12-31" })).toEqual(["uber12"]);
  });

  it("includes the whole last day", async () => {
    expect(await ids("accountTransactions", { from: "2026-03-05", to: "2026-03-05" })).toEqual(["uber3"]);
  });

  it("combines account, amount, direction and category", async () => {
    expect(await ids("accountTransactions", { query: "uber", accountId: "acc2", minAmount: 100, maxAmount: 125 })).toEqual(["uber12", "uber10"]);
    expect(await ids("accountTransactions", { direction: "income" })).toEqual(["in"]);
    expect(await ids("accountTransactions", { categoryId: "food" })).toEqual(["tx1"]);
  });

  it("filters cards by the sign the assistant sees", async () => {
    expect(await ids("creditCardsTransactions", { cardId: "card1", direction: "expense" })).toEqual(["ctx1"]);
    expect(await ids("creditCardsTransactions", { direction: "income" })).toEqual([]);
    expect((await search("recurrentTransactions", { cardId: "card1" })).result[0]).toMatchObject({ value: -40, card: "Roxinho" });
  });

  it.each([
    ["accounts", { query: "Conta", from: "2026-01-01" }],
    ["accountTransactions", { from: "2026-02-30" }],
    ["accountTransactions", { from: "2026-03-01", to: "2026-02-01" }],
    ["accountTransactions", {}],
  ])("explains the problem instead of ignoring it: %s %j", async (domain, params) => {
    expect(await search(domain, params)).toMatchObject({ success: false, errors: expect.anything() });
  });
});

describe("text search", () => {
  it("orders equal matches by the most recent date and says it is ambiguous", async () => {
    const result = await search("accountTransactions", { query: "Uber" });
    expect(result.result.map(({ id }: any) => id)).toEqual(["uber12", "uber11", "uber10", "uber9", "uber8"]);
    expect(result.notice).toContain("Ambiguous: 12");
  });

  it("is not ambiguous when one record matches better", async () => {
    expect((await search("accountTransactions", { query: "mercado" })).notice).toBeUndefined();
  });

  it.each([
    ["banks", "nu bank", "bank1"],
    ["categories", "alimentacao", "food"],
    ["categories", "餐饮", "zh"],
  ])("finds in %s: %s", async (domain, query, expected) => {
    repos.categories.put(new Category("zh", "餐饮", "utensils", "#ffffff"));
    expect((await ids(domain, { query }))[0]).toBe(expected);
  });

  it("does not return unrelated records", async () => {
    expect(await ids("accountTransactions", { query: "restaurante" })).toEqual([]);
    expect(await ids("accountTransactions", { query: "undefined" })).toEqual([]);
  });

  it("shows a short list, with a warning, when nothing matches", async () => {
    const result = await search("creditCards", { query: "cartão roxo" });
    expect(result.result).toHaveLength(1);
    expect(result.notice).toContain("Nothing matches");
  });

  it("does not fail with old records without a valid date", async () => {
    repos.accountTransactions.put(new AccountsRegistry("old", RegistryType.ACCOUNT, "acc1", -1, "Antigo", undefined as any));
    repos.accountTransactions.put(new AccountsRegistry("bad", RegistryType.ACCOUNT, "acc1", -1, "Antigo", new Date(NaN)));
    expect(await ids("accountTransactions", { query: "antigo" })).toHaveLength(2);
  });
});

describe("screens", () => {
  const go = (url: string, urlPathParams?: Record<string, unknown>) => tools.execute("navigate_to_screen", { url, urlPathParams });
  const template = "/creditcards/{cardId:string}/invoices/{selected?:string}";

  it.each([
    [template, { cardId: "card1", selected: "202604" }, "/creditcards/card1/invoices/202604"],
    [template, { cardId: "card1" }, "/creditcards/card1/invoices"],
    ["/creditcards/card1/invoices/202604", undefined, "/creditcards/card1/invoices/202604"],
    ["/creditcards/card1/invoices", undefined, "/creditcards/card1/invoices"],
    ["/creditcards/{id:string}", { id: "card1" }, "/creditcards/card1"],
  ])("opens %s with %j", async (url, params, expected) => {
    expect(await go(url, params)).toEqual({ success: true, result: expected });
  });

  it("still requires the mandatory parameters", async () => {
    expect(await go(template, { selected: "202604" })).toMatchObject({ success: false });
  });

  it.each([["credit card invoices", "invoices"], ["change language", "/settings/language"], ["transactions", "/timeline"]])(
    "finds the screen for %s", async (query, expected) => {
      const { result } = await tools.execute("search_screens", { query }) as any;
      expect(result[0].name).toContain(expected);
    });
});
