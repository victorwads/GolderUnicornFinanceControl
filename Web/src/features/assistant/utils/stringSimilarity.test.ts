import { describe, expect, it } from "vitest";
import { Similarity } from "./stringSimilarity";

const texts = ["Pão de Açúcar", "Troca de óleo", "Imposto de renda", "Cartão de crédito", "Tarifa manutenção conta corrente", "Dos", "Nubank"];
const rank = (query: string) => new Similarity<string>((text) => text).rank(query, texts).map(({ item }) => item);

describe("words that only link others", () => {
  it.each([
    ["sintomas de gripe", []],
    ["conta de luz", ["Tarifa manutenção conta corrente"]],
    ["pão de açúcar", ["Pão de Açúcar"]],
    ["imposto da renda", ["Imposto de renda"]],
    ["the oil of my house", []],
  ])("do not count as a match in %s", (query, expected) => expect(rank(query)).toEqual(expected));

  it("count when the query has nothing else", () => expect(rank("dos")[0]).toBe("Dos"));

  it("do not hide names typed with spaces", () => expect(rank("nu bank")).toEqual(["Nubank"]));

  it("do not lower the score of a query found entirely", () => {
    expect(new Similarity<string>((text) => text).rank("troca do óleo", texts)[0]).toMatchObject({ item: "Troca de óleo", score: 1 });
  });
});
