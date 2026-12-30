import type { ChatCompletionFunctionTool, ChatCompletionMessage } from "openai/resources/index";
import type { AIHistoryMessage } from "@models";

export type AiProviderId = "openrouter" | "anthropic";

/**
 * A history message plus what the provider that wrote it needs back unchanged, such as its
 * reasoning. Kept as text because it must return exactly as it came.
 */
export type AssistantHistoryMessage = AIHistoryMessage & {
  native?: { provider: AiProviderId; content: string };
};

export interface CompletionRequest {
  /** Whole conversation in the format it is stored, whoever wrote each message. */
  messages: AssistantHistoryMessage[];
  tools: ChatCompletionFunctionTool[];
  /** Model of the app. Providers with their own model setting ignore it. */
  appModel: string;
  signal?: AbortSignal;
}

export interface CompletionUsage {
  /** All input tokens, the cached ones included. */
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number | null } | null;
}

export interface CompletionResult {
  model?: string;
  /** Who served the request, for the conversation record. */
  servedBy: string;
  message: Pick<ChatCompletionMessage, "content" | "tool_calls"> | null;
  /** Only the tool calls of a "complete" response may run: in the others they can be partial. */
  outcome: "complete" | "truncated" | "refused";
  usage?: CompletionUsage;
  native?: AssistantHistoryMessage["native"];
}

export interface AssistantProvider {
  readonly id: AiProviderId;
  /** The app pays for it, so its spending limit applies. */
  readonly usesAppBudget: boolean;
  /** Every response is a tool call, so plain text is unexpected. */
  readonly alwaysCallsTools: boolean;
  /** The tool list must be the same during the whole conversation. */
  readonly needsStableTools: boolean;
  complete(request: CompletionRequest): Promise<CompletionResult>;
}

export type AiProviderErrorKind =
  | "missing_key" | "unreadable_key" | "missing_model"
  | "invalid_key" | "browser_blocked" | "permission" | "billing" | "spend_limit"
  | "rate_limit" | "overloaded" | "model_unavailable" | "conversation_too_long"
  | "invalid_request" | "network" | "unknown";

/** Has only data that is safe to show and store: never the key, the request or the original error. */
export class AiProviderError extends Error {
  constructor(
    public readonly provider: AiProviderId,
    public readonly kind: AiProviderErrorKind,
    public readonly status?: number,
    public readonly requestId?: string | null,
  ) {
    super([provider, kind, status, requestId].filter(Boolean).join(" "));
    this.name = "AiProviderError";
  }
}

export interface AiProviderModel {
  id: string;
  name: string;
}
