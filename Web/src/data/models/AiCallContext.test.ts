import { describe, expect, it } from "vitest";
import { AiCallContext } from "./AiCallContext";
import { USD_TO_BRL } from "../constants/currency";

describe("cached input pricing", () => {
  it("uses each request model rather than overcharging a mixed-model conversation", () => {
    const context = new AiCallContext("test", "gpt-6.1-sol");
    context.tokens = { input: 2000000, cachedInput: 1000000, output: 0 };
    context.history = [
      { role: "assistant", content: "", processing: { model: "gpt-6.1-sol", inputTokens: 1000000, cachedInputTokens: 1000000, inputPrice: 0.1, outputPrice: 0 } },
      { role: "assistant", content: "", processing: { model: "gpt-6-luna", inputTokens: 1000000, cachedInputTokens: 0, inputPrice: 0.1, outputPrice: 0 } },
    ];
    expect(context.getCostBRL()).toBeCloseTo(0.2 * USD_TO_BRL);
  });

  it("calculates legacy usage without message metadata", () => {
    const context = new AiCallContext("legacy", "gpt-6-luna");
    context.tokens = { input: 1000000, cachedInput: null, output: 0 };
    expect(context.getCostBRL()).toBeCloseTo(0.1 * USD_TO_BRL);
  });

  it("charges cached tokens once at the discounted rate", () => {
    const cost = AiCallContext.getByModelCosts("gpt-6.1-sol", {
      input: 1000000, cachedInput: 800000, output: 100000,
    });
    expect(cost.tokens).toBe(1100000);
    expect(cost.dolars).toBeCloseTo(1.48);
  });

  it.each([null, undefined])("handles missing cached input (%s)", cachedInput => {
    expect(AiCallContext.getByModelCosts("gpt-6-luna", {
      input: 1000000, cachedInput, output: 1000000,
    }).dolars).toBeCloseTo(0.6);
  });

  it("falls back to regular input pricing for models without a cached rate", () => {
    expect(AiCallContext.getByModelCosts("gpt-5-mini", {
      input: 1000000, cachedInput: 800000,
    }).dolars).toBeCloseTo(0.25);
  });

  it("clamps cached tokens to the total input", () => {
    expect(AiCallContext.getByModelCosts("gpt-6.1-sol", {
      input: 1000000, cachedInput: 2000000,
    }).dolars).toBeCloseTo(0.1);
  });
});
