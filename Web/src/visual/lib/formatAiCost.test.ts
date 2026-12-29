import { describe, expect, it } from "vitest";
import { formatAiCost } from "./formatAiCost";

const format = (value: number, locale = "pt-BR") => formatAiCost(value, locale).replace(/\s/g, " ");

describe("cost of the assistant", () => {
  it("uses the currency format of the language", () => {
    expect(format(1.4)).toBe("R$ 1,40");
    expect(format(1234.5)).toBe("R$ 1.234,50");
    expect(format(1.4, "en")).toBe("R$1.40");
    expect(format(0.01)).toBe("R$ 0,01");
  });

  it("does not show a small cost as nothing", () => {
    expect(format(0.0004)).toBe("< R$ 0,01");
    expect(format(0)).toBe("R$ 0,00");
    expect(format(NaN)).toBe("R$ 0,00");
  });
});
