import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.TZ = "America/Sao_Paulo";
vi.mock("@configs", () => ({ getCurrentUser: () => null }));
vi.mock("@repositories", () => ({ default: vi.fn() }));

import { Account, AccountsRegistry, Category, CreditCardRegistry, RegistryType, toSignedValue } from "@models";
import { AssistantTools } from "./AssistantToolsDefinition";
import { createRepositories } from "./testRepositories";

let repos: ReturnType<typeof createRepositories>;
let tools: AssistantTools;
const run = (name: string, args: Record<string, unknown>) => tools.execute(name, args) as Promise<any>;
const question = async (name: string, args: Record<string, unknown>) => {
  const plan = await tools.prepare(name, args);
  if (!plan?.success) throw new Error(`Not prepared: ${JSON.stringify(plan)}`);
  return plan.result.question;
};

beforeEach(() => {
  repos = createRepositories();
  tools = new AssistantTools(repos.asRepositories);
});

describe("write result", () => {
  it("returns the id only after the write was accepted", async () => {
    const result = await run("accounts_create", { name: "Nova", bankId: "bank1", type: "CURRENT" });
    expect(result).toMatchObject({ success: true, result: { name: "Nova" } });
    expect(repos.accounts.stored(result.result.id)?.name).toBe("Nova");
  });

  it.each([
    ["accounts", "accounts_create", { name: "Nova", bankId: "bank1", type: "CURRENT" }],
    ["accounts", "accounts_update", { id: "acc1", name: "Outra" }],
    ["accounts", "accounts_delete_by_id", { id: "acc1" }],
  ] as const)("reports a refused write in %s with %s", async (repository, tool, args) => {
    repos[repository].writeError = new Error("permission-denied");
    const result = await run(tool, args);
    expect(result.success).toBe(false);
    expect(result.errors).toContain("permission-denied");
  });

  it("tells pending from saved and warns when the server refuses it later", async () => {
    tools.onWriteRejected = vi.fn();
    repos.accounts.writeState = "pending";
    const result = await run("accounts_update", { id: "acc1", name: "Outra" });
    expect(result).toMatchObject({ success: true, notice: expect.stringContaining("waiting") });

    repos.accounts.rejectLater(["someone-else"]);
    expect(tools.onWriteRejected).not.toHaveBeenCalled();
    repos.accounts.rejectLater(["acc1"]);
    expect(tools.onWriteRejected).toHaveBeenCalledTimes(1);
  });

  it("writes both sides of a transfer in the same call", async () => {
    const result = await run("accountTransfersTransactions_create", {
      sourceAccountId: "acc1", targetAccountId: "acc2", value: -70, description: "Pix", date: "2026-05-10",
    });
    expect(repos.accountTransactions.saveAll).toHaveBeenCalledTimes(1);
    expect(result.result.map(({ accountId, value }: any) => [accountId, value])).toEqual([["acc1", -70], ["acc2", 70]]);
    expect(new Set(result.result.map(({ id }: any) => id)).size).toBe(2);
  });
});

describe("updates", () => {
  it("does not touch fields that were not sent", async () => {
    await run("accounts_update", { id: "acc1", name: "Outra" });
    expect(repos.accounts.saveAll).toHaveBeenCalledWith([{ id: "acc1", name: "Outra" }], { merge: true });
    expect(repos.accounts.stored("acc1")).toMatchObject({ name: "Outra", color: "#112233" });
  });

  it("creates without color instead of saving the text undefined", async () => {
    const { result } = await run("accounts_create", { name: "Nova", bankId: "bank1", type: "CURRENT" });
    expect(repos.accounts.stored(result.id)?.color).toBeUndefined();
  });

  it.each([
    ["nothing", { id: "tx1" }],
    ["an empty text", { id: "tx1", observation: "" }],
    ["the same value", { id: "tx1", description: "Mercado" }],
    ["an unknown field", { id: "tx1", archived: true }],
    ["null in a required field", { id: "tx1", description: null }],
    ["null in a boolean", { id: "tx1", paid: null }],
  ])("fails when it receives %s", async (_, args) => {
    expect((await run("accountTransactions_update", args)).success).toBe(false);
    expect(repos.accountTransactions.saveAll).not.toHaveBeenCalled();
  });

  it("clears an optional field with null", async () => {
    expect((await run("accountTransactions_update", { id: "tx1", observation: null, categoryId: null })).success).toBe(true);
    expect(repos.accountTransactions.stored("tx1")).toMatchObject({ observation: null, categoryId: null });
  });

  it("ignores the record itself when checking unique names", async () => {
    expect((await run("accounts_update", { id: "acc1", name: "Conta A", color: "#000000" })).success).toBe(true);
    expect((await run("creditCards_update", { id: "card1", name: "Roxinho", limit: 2000 })).success).toBe(true);
    expect((await run("accounts_update", { id: "acc1", name: "conta b" })).success).toBe(false);
  });

  it("compares category names inside the stored parent", async () => {
    // "Extra" exists as a root category, which is a different place
    expect((await run("categories_update", { id: "lunch", name: "Extra" })).success).toBe(true);
    expect((await run("categories_update", { id: "food", name: "Extra" })).success).toBe(false);
  });

  it("does not find a deleted record", async () => {
    await run("creditCardsTransactions_delete_by_id", { id: "ctx1" });
    expect((await run("creditCardsTransactions_update", { id: "ctx1", description: "x" })).success).toBe(false);
  });

  it("keeps the sign of card entries as the assistant sent it", async () => {
    const result = await run("recurrentTransactions_update", { id: "rec1", value: -60 });
    expect(result.result).toEqual({ id: "rec1", value: -60 });
    expect(repos.recurrentTransactions.stored("rec1")).toMatchObject({ value: 60 });
    const created = await run("creditCardsTransactions_create", { cardId: "card1", value: -10, description: "x", date: "2026-12-05" });
    expect(created.result).toMatchObject({ value: -10, date: "2026-12-05T00:00" });
    expect(toSignedValue(repos.creditCardsTransactions.stored(created.result.id)!)).toBe(-10);
  });

  it.each<[string, object, object, string]>([
    ["keeps", {}, { invoice: "2026-06", invoiceKept: true }, "A fatura continua a mesma: 2026-06"],
    ["changes", { month: 7 }, { invoice: "2026-07", month: 7 }, "Mês da fatura: 6 → 7"],
  ])("tells when a new date %s the invoice", async (_, invoice, expected, question) => {
    // The rule that decides it belongs to the model
    const date = new Date(2026, 4, 20);
    const original = CreditCardRegistry.metadata.from;
    CreditCardRegistry.metadata.from = () => ({ success: true, result: { date, ...invoice } });
    tools = new AssistantTools(repos.asRepositories);
    CreditCardRegistry.metadata.from = original;
    const plan = await tools.prepare("creditCardsTransactions_update", { id: "ctx1", date: "2026-05-20" }) as any;
    expect(plan.result.question).toContain(question);
    const { result } = await plan.result.commit();
    expect(result).toMatchObject(expected);
    expect("invoiceKept" in result).toBe("invoiceKept" in expected);
  });

  it("tells in which invoice a card purchase is, whatever the rule that chose it", async () => {
    const invoiceOf = (id: string) => {
      const { month, year } = repos.creditCardsTransactions.stored(id)!;
      return `${year}-${String(month).padStart(2, "0")}`;
    };
    const created = await run("creditCardsTransactions_create", { cardId: "card1", value: -10, description: "x", date: "2026-12-05" });
    expect(created.result.invoice).toBe(invoiceOf(created.result.id));

    const moved = await run("creditCardsTransactions_update", { id: created.result.id, invoiceMonth: 3, invoiceYear: 2028 });
    expect(moved.result).toMatchObject({ invoice: "2028-03" });
    const renamed = await run("creditCardsTransactions_update", { id: created.result.id, description: "y" });
    expect(renamed.result).toEqual({ id: created.result.id, description: "y" });
  });
});

describe("dates", () => {
  const create = (date: string) => run("accountTransactions_create", { accountId: "acc1", value: -10, description: "x", date });

  it.each([["2026-05-05", 0], ["2026-05-05T00:00", 0], ["2026-05-05T22:30", 22]])("keeps the local day of %s", async (date, hours) => {
    const { result } = await create(date);
    const saved = repos.accountTransactions.stored(result.id)!.date;
    expect([saved.getMonth(), saved.getDate(), saved.getHours()]).toEqual([4, 5, hours]);
  });

  it.each(["2026-13-45T12:00", "2026-02-30", "05/05/2026"])("refuses %s", async (date) => {
    expect((await create(date)).success).toBe(false);
  });

  it("returns an error, without throwing, for a card purchase with an invalid date", async () => {
    const args = { cardId: "card1", value: -10, description: "x", date: "amanhã" };
    await expect(run("creditCardsTransactions_create", args)).resolves.toMatchObject({ success: false });
  });
});

describe("protected records", () => {
  it.each([
    ["accountTransactions_update", { id: "out", value: 5 }],
    ["accountTransactions_delete_by_id", { id: "in" }],
    ["categories_update", { id: "transfer", color: "#000000" }],
    ["categories_delete_by_id", { id: "transfer" }],
  ])("%s refuses %j", async (tool, args) => {
    expect((await run(tool, args)).success).toBe(false);
    expect(repos.accountTransactions.delete).not.toHaveBeenCalled();
    expect(repos.categories.delete).not.toHaveBeenCalled();
  });

  it.each([
    ["accountTransactions_create", { accountId: "acc1", value: -1, description: "x", date: "2026-05-10", categoryId: "transfer" }],
    ["accountTransactions_update", { id: "tx1", categoryId: "transfer" }],
    ["creditCardsTransactions_update", { id: "ctx1", categoryId: "transfer" }],
    ["recurrentTransactions_update", { id: "rec1", categoryId: "transfer" }],
    ["categories_update", { id: "lunch", parentId: "transfer" }],
  ])("%s does not use an internal category", async (tool, args) => {
    expect(await run(tool, args)).toMatchObject({ success: false, errors: [expect.stringContaining("only by the app")] });
  });

  it("lets a common entry leave the transfer category", async () => {
    repos.accountTransactions.put(new AccountsRegistry("wrong", RegistryType.ACCOUNT, "acc1", -9, "Mercado", new Date(2026, 4, 3), true, [], "transfer"));
    expect((await run("accountTransactions_update", { id: "wrong", categoryId: "food" })).success).toBe(true);
    expect(repos.accountTransactions.stored("wrong")).toMatchObject({ categoryId: "food" });
  });

  it("offers null only for the fields that accept it", () => {
    tools.useDomains(["accounts"]);
    const { properties } = tools.buildToolSchema().find((tool) => tool.function.name === "accounts_update")!.function.parameters as any;
    expect(properties.color.type).toEqual(["string", "null"]);
    expect(properties.initialBalance.type).toBe("number");
  });

  it("does not delete through a create tool", async () => {
    expect((await run("categories_create", { remove: true, id: "extra" })).success).toBe(false);
    expect(repos.categories.delete).not.toHaveBeenCalled();
  });
});

describe("confirmation question", () => {
  it("shows only what changes, from and to, with names instead of ids", async () => {
    const text = await question("accountTransactions_update", { id: "tx1", value: -60, accountId: "acc2", categoryId: null, description: "Mercado" });
    expect(text.replace(/\u00a0/g, " ").split("\n")).toEqual([
      "Posso alterar lançamento de conta “Mercado”?",
      "• Conta: Conta A → Conta B",
      "• Categoria: Almoço → vazio",
      "• Valor: -R$ 50,00 → -R$ 60,00",
      expect.stringContaining("sim"),
    ]);
  });

  it("shows card values with the sign used by the assistant", async () => {
    const text = await question("creditCardsTransactions_update", { id: "ctx1", value: -90 });
    expect(text.replace(/\u00a0/g, " ")).toContain("Valor: -R$ 80,00 → -R$ 90,00");
  });

  it("warns how many records are linked before deleting", async () => {
    const text = await question("accounts_delete_by_id", { id: "acc1" });
    expect(text).toContain("Registros vinculados: 2 (lançamento de conta)");
    expect(text).toContain("Registros vinculados: 1 (cartão de crédito)");
    expect(await question("creditCards_delete_by_id", { id: "card1" })).toContain("Registros vinculados: 1 (fatura)");
    expect(await question("categories_delete_by_id", { id: "food" })).toContain("Registros vinculados: 1 (categoria)");
  });

  it("refuses to save when the record changed after the question", async () => {
    const plan = await tools.prepare("accounts_update", { id: "acc1", name: "Outra" });
    repos.accounts.put(Object.assign(new Account("acc1", "Renomeada", 100, "bank1"), { color: "#112233" }));
    expect(await (plan as any).result.commit()).toMatchObject({ success: false });
    expect(repos.accounts.saveAll).not.toHaveBeenCalled();
  });

  it("refuses to delete when something was linked after the question", async () => {
    const plan = await tools.prepare("categories_delete_by_id", { id: "extra" });
    repos.categories.put(new Category("new", "Nova", "utensils", "#ffffff", "extra"));
    expect(await (plan as any).result.commit()).toMatchObject({ success: false });
  });
});

describe("tool schema", () => {
  const all = ["accounts", "categories", "accountTransactions", "accountTransfersTransactions", "creditCards", "creditCardsTransactions", "recurrentTransactions"];

  it("has no repeated tool, even after entering and leaving onboarding", () => {
    tools.setOnboarding(true);
    tools.setOnboarding(false);
    tools.setOnboarding(true);
    tools.useDomains(all);
    const names = tools.buildToolSchema().map(({ function: { name } }) => name);
    expect(names).toHaveLength(new Set(names).size);
    expect(names).toContain("finish_onboarding");
  });

  it("starts each conversation only with its own domains", async () => {
    await run("list_domain_actions", { domain: "accounts" });
    const size = tools.buildToolSchema().length;
    tools.useDomains([]);
    expect(tools.buildToolSchema().length).toBeLessThan(size);
  });
});
