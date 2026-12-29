import { describe, expect, it, vi } from "vitest";
vi.hoisted(() => { (globalThis as any).Lang = { commons: { selectOptions: () => "" } }; });
import { filterByLabel } from "./select-list";

describe("SelectList search", () => {
  it("matches the label, ignoring case and accents", () => {
    expect(filterByLabel("id-1", "itau", ["Itaú"])).toBe(1);
    expect(filterByLabel("id-1", "NUBANK", ["Nubank"])).toBe(1);
  });
  it("does not match the internal id", () => {
    expect(filterByLabel("nub-123", "nub", ["Scotiabank"])).toBe(0);
  });
  it("finds subcategories by parent, ranked after label matches", () => {
    const byParent = filterByLabel("x", "casa", ["Aluguel", "Casa"]);
    expect(byParent).toBeGreaterThan(0);
    expect(byParent).toBeLessThan(filterByLabel("y", "casa", ["Casa"]));
  });
});
