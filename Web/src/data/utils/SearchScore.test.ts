import { describe, expect, it } from "vitest";
import { searchScore } from "./SearchScore";

const entry = { description: "ENEL Distribuição", name: "Conta Itaú", category: "Água e Luz", value: -120 };

describe("timeline search", () => {
  it.each(["distribuicao", "DISTRIBUIÇÃO", "enel distribuição", "itau", "agua", "ÁGUA"])("finds %s", (query) => {
    expect(searchScore(query, entry)).toBeGreaterThan(0);
  });

  it("finds a text written without accents when the query has them", () => {
    expect(searchScore("Distribuição", { description: "ENEL DISTRIBUICAO" })).toBeGreaterThan(0);
  });

  it("still finds nothing for other words, or in absent fields", () => {
    expect(searchScore("mercado", entry)).toBe(0);
    expect(searchScore("distribuicao", {})).toBe(0);
  });
});
