import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.TZ = "America/Sao_Paulo";
vi.mock("@configs", () => ({ getCurrentUser: () => null }));
vi.mock("@repositories", () => ({ default: vi.fn() }));

import { AccountsRegistry, RegistryType } from "@models";
import { AssistantTools } from "./AssistantToolsDefinition";
import { createRepositories } from "./testRepositories";

const JUNE = new Date(2026, 5, 1);
const NOTHING_YET = new Date(2100, 0, 1);

let repos: ReturnType<typeof createRepositories>;
let tools: AssistantTools;
const run = (name: string, args: Record<string, unknown> = {}) => tools.execute(name, args) as Promise<any>;
const search = (params: Record<string, unknown>) => run("search_id_in_domain", { domain: "accountTransactions", ...params });
const histories = () => [repos.accountTransactions, repos.creditCardsTransactions, repos.creditCardsInvoices];

beforeEach(() => {
  repos = createRepositories();
  for (let month = 0; month < 12; month++) {
    repos.accountTransactions.put(new AccountsRegistry(
      `uber${month + 1}`, RegistryType.ACCOUNT, "acc1", -10, "Uber", new Date(2026, month, 5, 12), true, [], "extra"));
  }
  tools = new AssistantTools(repos.asRepositories);
});

describe("search", () => {
  it("reads in parts and keeps the best of all of them", async () => {
    const result = await search({ query: "uber", limit: 3 });
    expect(result.result.map(({ id }: any) => id)).toEqual(["uber12", "uber11", "uber10"]);
    expect(result.notice).toContain("Showing 3 of 12");
    expect(result.notice).toContain("Ambiguous: 12");
    expect(result.notice).not.toContain("Not checked");
    expect(repos.accountTransactions.largestPart).toBe(2);
  });

  it("never says that something does not exist when part was not checked", async () => {
    repos.accountTransactions.onDeviceSince = JUNE;
    const result = await search({ query: "mercado" });
    expect(result.success).toBe(false);
    expect(result.errors).toContain("from the beginning to 2026-05-31");
    expect(result.errors).toContain("download_history");
    expect(repos.accountTransactions.walk).not.toHaveBeenCalled();
  });

  it("does the same without any history on the device", async () => {
    repos.accountTransactions.onDeviceSince = NOTHING_YET;
    expect(await search({ query: "uber" })).toMatchObject({ success: false });
  });

  it("tells what was not checked together with what was found", async () => {
    repos.accountTransactions.onDeviceSince = JUNE;
    const result = await search({ query: "uber", limit: 2 });
    expect(result.result.map(({ id }: any) => id)).toEqual(["uber12", "uber11"]);
    expect(result.notice).toContain("Not checked: from the beginning to 2026-05-31");
    expect(result.notice).toContain("of at least 7 matches");
  });

  it("is complete when the requested period is on the device", async () => {
    repos.accountTransactions.onDeviceSince = JUNE;
    expect(await search({ query: "mercado", from: "2026-07-01", to: "2026-07-31" })).toMatchObject({ success: true });
    expect(repos.accountTransactions.walkLocal).toHaveBeenLastCalledWith(
      { range: { start: new Date(2026, 6, 1), end: new Date(2026, 6, 31, 23, 59, 59, 999) } }, expect.any(Function));
  });

  it("treats a failure in the middle as incomplete, not as the end", async () => {
    repos.accountTransactions.failAtPart = 3;
    const found = await search({ query: "uber" });
    expect(found.notice).toContain("Not checked");
    expect((await search({ query: "mercado" })).success).toBe(false);
  });
});

describe("count", () => {
  it("is the total only with everything checked", async () => {
    expect((await run("accountTransactions_count")).result.count).toBe(15);
  });

  it.each([["old months are missing", () => { repos.accountTransactions.onDeviceSince = JUNE; }, 7], ["it fails in the middle", () => { repos.accountTransactions.failAtPart = 2; }, 2]])(
    "is only a minimum when %s", async (_, setup, minimum) => {
      setup();
      const result = await run("accountTransactions_count");
      expect(result.result).not.toHaveProperty("count");
      expect(result.result.atLeast).toBe(minimum);
      expect(result.notice).toContain(`at least ${minimum}`);
    });
});

describe("deleting an account, card or category", () => {
  const targets = [["accounts", "acc1"], ["creditCards", "card1"], ["categories", "extra"]] as const;

  it.each(targets)("is refused in %s while the links are not all checked", async (domain, id) => {
    histories().forEach((history) => { history.onDeviceSince = JUNE; });
    const plan = await tools.prepare(`${domain}_delete_by_id`, { id });
    expect(plan).toMatchObject({ success: false, errors: expect.stringContaining("download_history") });
    expect(repos[domain].delete).not.toHaveBeenCalled();
  });

  it.each(targets)("is possible in %s after the history is downloaded", async (domain, id) => {
    histories().forEach((history) => { history.onDeviceSince = JUNE; });
    const refused = await run(`${domain}_delete_by_id`, { id }) as any;
    const domains = refused.errors.match(/domains \[(.*?)\]/)[1].split(", ");
    expect(await run("download_history", { domains })).toMatchObject({ success: true });
    expect(await run(`${domain}_delete_by_id`, { id })).toMatchObject({ success: true });
  });

  it("is refused when the reading fails in the middle", async () => {
    repos.accountTransactions.failAtPart = 2;
    expect(await run("accounts_delete_by_id", { id: "acc1" })).toMatchObject({ success: false });
  });

  it("checks everything again when the user accepts", async () => {
    const plan = await tools.prepare("accounts_delete_by_id", { id: "acc1" }) as any;
    repos.accountTransactions.onDeviceSince = JUNE;
    expect(await plan.result.commit()).toMatchObject({ success: false });
    expect(repos.accounts.delete).not.toHaveBeenCalled();
  });
});

describe("downloading", () => {
  it("asks with the period and reads the server only when accepted", async () => {
    repos.accountTransactions.onDeviceSince = JUNE;
    const plan = await tools.prepare("download_history", { domains: ["accountTransactions"], from: "2026-01-01", to: "2026-03-31" }) as any;
    expect(plan.result.effect).toBe("download");
    expect(plan.result.question).toContain("de 01/01/2026 a 31/03/2026");
    expect(repos.accountTransactions.walk).not.toHaveBeenCalled();
    await plan.result.commit();
    expect(repos.accountTransactions.walk).toHaveBeenCalledTimes(1);
  });

  it("does not pretend to be complete when offline or cancelled", async () => {
    repos.accountTransactions.onDeviceSince = JUNE;
    repos.accountTransactions.isOnline = false;
    expect(await run("download_history", { domains: ["accountTransactions"] })).toMatchObject({ success: false, errors: expect.stringContaining("incomplete") });

    repos.accountTransactions.isOnline = true;
    const plan = await tools.prepare("download_history", { domains: ["accountTransactions"] }) as any;
    expect(await plan.result.commit(AbortSignal.abort())).toMatchObject({ success: false });
  });

  it.each([[{ domains: [] }], [{ domains: ["accounts"] }], [{ domains: ["accountTransactions"], from: "2026-02-30" }], [{ domains: ["accountTransactions"], from: "2026-03-01", to: "2026-01-01" }]])(
    "refuses %j", async (args) => expect(await run("download_history", args)).toMatchObject({ success: false }));
});

describe("an entry of a month that is not loaded", () => {
  beforeEach(() => { repos.accountTransactions.onDeviceSince = JUNE; });

  it("is updated and deleted after being read by id", async () => {
    expect(await run("accountTransactions_update", { id: "uber1", description: "Táxi" })).toMatchObject({ success: true });
    expect(repos.accountTransactions.stored("uber1")).toMatchObject({ description: "Táxi", value: -10 });
    expect(await run("accountTransactions_delete_by_id", { id: "uber2" })).toMatchObject({ success: true });
    expect(repos.accountTransactions.stored("uber2")?._deletedAt).toBeInstanceOf(Date);
  });

  it("may exist when it cannot be read", async () => {
    repos.accountTransactions.isOnline = false;
    for (const [tool, args] of [["accountTransactions_update", { id: "uber1", description: "x" }], ["accountTransactions_delete_by_id", { id: "uber1" }]] as const) {
      const result = await run(tool, args);
      expect(result.success).toBe(false);
      expect(result.errors).toContain("may exist");
      expect(result.errors).not.toContain("not found");
    }
    expect(repos.accountTransactions.saveAll).not.toHaveBeenCalled();
  });

  it("is reported as not found only when the server answered", async () => {
    expect((await run("accountTransactions_update", { id: "nope", description: "x" })).errors).toContain("not found");
  });
});
