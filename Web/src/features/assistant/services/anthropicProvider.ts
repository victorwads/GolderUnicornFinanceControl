import type Anthropic from "@anthropic-ai/sdk";

import { addResourceUse } from "@resourceUse";

import {
  AiProviderError,
  type AiProviderErrorKind,
  type AiProviderModel,
  type AssistantProvider,
  type CompletionRequest,
  type CompletionResult,
} from "../models/aiProvider";
import { getAnthropicModel } from "./aiProviderSettings";
import { readAnthropicKey } from "./anthropicKey";
import { fromAnthropicMessage, toAnthropicConversation } from "./anthropicMessages";

type Sdk = typeof import("@anthropic-ai/sdk");

/** Includes the reasoning. Above this the SDK requires streaming, which the assistant does not use. */
const MAX_OUTPUT_TOKENS = 16_000;

/**
 * Direct calls to the Messages API with the person's own key. The OpenAI compatible endpoint was not
 * used: it has no prompt caching, and Anthropic offers it for evaluation, not for production.
 */
export class AnthropicProvider implements AssistantProvider {
  readonly id = "anthropic";
  readonly usesAppBudget = false;
  // Forcing a tool call is an error in the current models
  readonly alwaysCallsTools = false;
  // The tools come before the messages, so changing them discards the cache and the reasoning
  readonly needsStableTools = true;

  async complete({ messages, tools, signal }: CompletionRequest): Promise<CompletionResult> {
    const stored = await readAnthropicKey();
    if (stored.status !== "ready") {
      throw new AiProviderError("anthropic", stored.status === "missing" ? "missing_key" : "unreadable_key");
    }
    const model = getAnthropicModel()?.id;
    if (!model) throw new AiProviderError("anthropic", "missing_model");

    return withClient(stored.key, async (client, sdk) => {
      addResourceUse({ ai: { [model]: { requests: 1 } } });
      const send = async (withReasoning: boolean) => {
        const { context, ...conversation } = toAnthropicConversation(messages, tools, { withReasoning });
        const response = await client.messages.create({
          model,
          max_tokens: MAX_OUTPUT_TOKENS,
          cache_control: { type: "ephemeral" },
          ...conversation,
        }, { signal });
        return fromAnthropicMessage(response, context);
      };

      try {
        return await send(true);
      } catch (error) {
        if (!isReasoningRefused(error, sdk)) throw error;
        // Same model and conversation, without the earlier reasoning the API no longer accepts
        return send(false);
      }
    });
  }
}

/** Newest first. Also proves that the key works from this device. */
export async function listAnthropicModels(key: string): Promise<AiProviderModel[]> {
  return withClient(key, async (client) => {
    const models: AiProviderModel[] = [];
    for await (const { id, display_name } of client.models.list({ limit: 100 })) {
      models.push({ id, name: display_name || id });
    }
    return models;
  });
}

async function withClient<T>(key: string, action: (client: Anthropic, sdk: Sdk) => Promise<T>): Promise<T> {
  // Loaded on demand: most people never use it
  const sdk = await import("@anthropic-ai/sdk").catch(() => {
    throw new AiProviderError("anthropic", "network");
  });
  try {
    const client = new sdk.default({
      apiKey: key,
      // The key belongs to the person using this device, so there is no one else to hide it from
      dangerouslyAllowBrowser: true,
      logLevel: "off",
    });
    return await action(client, sdk);
  } catch (error) {
    throw toProviderError(error, sdk);
  }
}

/** The API has no error code for this case; if the text changes, the person only sees the error. */
function isReasoningRefused(error: unknown, { BadRequestError }: Sdk): boolean {
  return error instanceof BadRequestError && /bound to a different conversation|thinking.*cannot be modified/i.test(error.apiMessage ?? "");
}

/** The original error holds the request, so it goes no further than here. */
function toProviderError(error: unknown, { APIError, APIConnectionError, APIUserAbortError }: Sdk): AiProviderError {
  const fail = (kind: AiProviderErrorKind, status?: number, requestId?: string | null) =>
    new AiProviderError("anthropic", kind, status, requestId);

  if (error instanceof AiProviderError) return error;
  if (error instanceof APIUserAbortError) return fail("unknown");
  if (error instanceof APIConnectionError) return fail("network");
  if (!(error instanceof APIError)) return fail("unknown");

  const { status, type, errorCode, apiMessage, requestID } = error;
  const kind = ((): AiProviderErrorKind => {
    if (errorCode?.endsWith("spend_limit_reached")) return "spend_limit";
    if (type === "overloaded_error") return "overloaded";
    switch (status) {
      case 400: return "invalid_request";
      // The key may be right: some organizations do not accept requests from a browser
      case 401: return apiMessage?.startsWith("CORS requests are not allowed") ? "browser_blocked" : "invalid_key";
      case 402: return "billing";
      case 403: return "permission";
      case 404: return "model_unavailable";
      case 413: return "conversation_too_long";
      case 429: return "rate_limit";
      default: return Number(status) >= 500 ? "overloaded" : "unknown";
    }
  })();
  return fail(kind, status, requestID);
}
