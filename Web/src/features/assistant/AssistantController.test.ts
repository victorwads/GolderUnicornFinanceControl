import { describe, expect, it, vi } from "vitest";
vi.mock("@repositories", () => ({ default: vi.fn() }));
vi.mock("./tools/AssistantToolsDefinition", () => ({ AssistantTools: class {} }));
vi.mock("./createOpenAIClient", () => ({ createOpenAIClient: vi.fn(), clearOpenRouterSessionCache: vi.fn() }));
import AssistantController from "./AssistantController";
import { AiCallContext } from "@models";
import { setInstance } from "@resourceUse";
import { USD_TO_BRL } from "../../data/constants/currency";

describe("assistant cached usage pipeline", () => {
  it.each([800000, null, undefined])("captures cache (%s), records history and preserves cost", cached_tokens => {
    const add = vi.fn();
    setInstance({ currentUse: {}, add });
    try {
      const controller = Object.create(AssistantController.prototype);
      controller.model = "gpt-6.1-sol";
      const set = vi.fn();
      controller.repositories = { aiCalls: { set } };
      const context = new AiCallContext("pipeline", controller.model);
      const usage = controller.recordUsage({ model: controller.model, usage: {
        prompt_tokens: 1000000, completion_tokens: 100000,
        prompt_tokens_details: { cached_tokens },
      } }, context);
      controller.appendAssistantResponse({ role: "assistant", content: "", tool_calls: [] }, context, [], usage);
      const expected = cached_tokens == null ? 3 : 1.48;
      expect(context.tokens.cachedInput).toBe(cached_tokens ?? 0);
      expect(add).toHaveBeenCalledWith({ ai: { "gpt-6.1-sol": {
        input: 1000000, cachedInput: cached_tokens ?? 0, output: 100000,
      } } });
      expect(context.history[0].processing?.cachedInputTokens).toBe(cached_tokens ?? 0);
      expect(context.getCostBRL()).toBeCloseTo(expected * USD_TO_BRL);
      expect(set).toHaveBeenCalledWith(expect.objectContaining({ tokens: context.tokens, history: context.history }), true);
    } finally {
      setInstance(null);
    }
  });
});
