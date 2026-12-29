import { beforeEach, describe, expect, it, vi } from "vitest";

const registries = vi.hoisted(() => ({ list: [] as { year: number; month: number }[] }));
vi.mock("./RepositoryWithCrypt", () => ({
  default: class { saved: any[] = []; getCache() { return this.saved; } },
}));
vi.mock(".", () => ({
  default: () => ({ creditCardsTransactions: { getRegistriesByCard: () => registries.list } }),
}));

import CreditCardInvoicesRepository from "./CreditCardsInvoicesRepository";

const saved = (year: number, month: number) => ({ cardId: "card", year, month, id: `${year}-${month}` });

function months(savedInvoices: any[], entries: [number, number][]) {
  const repo: any = new CreditCardInvoicesRepository();
  repo.saved = savedInvoices;
  registries.list = entries.map(([year, month]) => ({ year, month }));
  return repo.getInvoices("card").map((invoice: any) => [invoice.year, invoice.month]);
}

describe("CreditCardInvoicesRepository.getInvoices", () => {
  beforeEach(() => { registries.list = []; });

  it("goes on into the next year", () => {
    expect(months([saved(2026, 11)], [[2027, 2], [2027, 1], [2026, 12]]))
      .toEqual([[2026, 11], [2026, 12], [2027, 1], [2027, 2]]);
  });

  it("starts at the oldest entry when no invoice was saved", () => {
    expect(months([], [[2027, 1], [2026, 11]])).toEqual([[2026, 11], [2026, 12], [2027, 1]]);
  });

  it("does not fill the gap to an entry with a wrong year", () => {
    expect(months([], [[202, 5], [2026, 11]])).toEqual([[202, 5], [2026, 11]]);
  });

  it("adds nothing without entries or with only older entries", () => {
    expect(months([], [])).toEqual([]);
    expect(months([saved(2027, 1)], [[2026, 12]])).toEqual([[2027, 1]]);
  });
});
