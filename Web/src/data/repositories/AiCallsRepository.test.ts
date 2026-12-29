import { describe, expect, it } from "vitest";
import AiCallsRepository from "./AiCallsRepository";
import { AiCallContext } from "../models/AiCallContext";

describe("AI call cache persistence", () => {
  it.each([null, 800])("preserves cached input (%s) in tokens and processing", async cachedInput => {
    const repository = Object.create(AiCallsRepository.prototype);
    Object.defineProperty(repository, "modelClass", { value: AiCallContext });
    const context = new AiCallContext("roundtrip", "gpt-6.1-sol");
    context.tokens = { input: 1000, cachedInput, output: 100 };
    context.history = [{ role: "assistant", content: "ok", processing: {
      model: context.model, inputTokens: 1000, cachedInputTokens: cachedInput,
      outputTokens: 100,
    } }];
    const data = await (repository as any).toFirestore(context);
    const restored = await (repository as any).fromFirestore(context.id, data);
    expect(restored.tokens.cachedInput).toBe(cachedInput);
    expect(restored.history[0].processing.cachedInputTokens).toBe(cachedInput);
    expect(restored.getCostBRL()).toBeCloseTo(context.getCostBRL());
  });

  it("reads legacy documents without cached input", async () => {
    const repository = Object.create(AiCallsRepository.prototype);
    Object.defineProperty(repository, "modelClass", { value: AiCallContext });
    const restored = await (repository as any).fromFirestore("legacy", {
      model: "gpt-6-luna", tokens: { input: 1000, output: 100 }, history: [],
    });
    expect(restored.tokens.cachedInput).toBeUndefined();
    expect(Number.isFinite(restored.getCostBRL())).toBe(true);
  });
});
