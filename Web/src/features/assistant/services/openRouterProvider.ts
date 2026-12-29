import type { OpenAI } from "openai";
import type { ChatCompletionMessageParam } from "openai/resources/index";

import { addResourceUse } from "@resourceUse";

import { clearOpenRouterSessionCache, createOpenAIClient } from "../createOpenAIClient";
import type { AssistantHistoryMessage, AssistantProvider, CompletionRequest, CompletionResult } from "../models/aiProvider";

export class OpenRouterProvider implements AssistantProvider {
  readonly id = "openrouter";
  readonly usesAppBudget = true;
  readonly alwaysCallsTools = true;
  readonly needsStableTools = false;

  private client: OpenAI | null = null;

  async complete({ messages, tools, appModel: model, signal }: CompletionRequest): Promise<CompletionResult> {
    addResourceUse({ ai: { [model]: { requests: 1 } } });
    try {
      this.client ??= await createOpenAIClient();
      const completion = await this.client.chat.completions.create({
        model,
        messages: messages.map(toRequestMessage),
        tools,
        tool_choice: "required",
        parallel_tool_calls: true,
        ...(model.includes("gpt-5")
          ? { reasoning_effort: "none" }
          : { temperature: 0.1 }),
      }, { signal });

      const choice = completion.choices[0];
      return {
        model: completion.model,
        servedBy: (completion as { provider?: string }).provider || "OpenRouter",
        message: choice?.message ?? null,
        outcome: choice?.finish_reason === "length" ? "truncated" : "complete",
        usage: completion.usage,
      };
    } catch (error) {
      const { status } = (error ?? {}) as { status?: number };
      if (status === 401 || status === 403) {
        // The key was refused: get another one next time. Nothing else in the session is related to it.
        this.client = null;
        clearOpenRouterSessionCache();
      }
      throw error;
    }
  }
}

/** Fields we keep in the history for the app must not be sent, and paid for, in every request. */
function toRequestMessage(message: AssistantHistoryMessage): ChatCompletionMessageParam {
  const { processing, native, available_tools, ...request } = message as AssistantHistoryMessage & { available_tools?: string[] };
  return request as ChatCompletionMessageParam;
}
