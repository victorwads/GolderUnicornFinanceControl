import type Anthropic from "@anthropic-ai/sdk";
import type { ChatCompletionFunctionTool, ChatCompletionMessageFunctionToolCall } from "openai/resources/index";

import type { AssistantHistoryMessage, CompletionResult } from "../models/aiProvider";

type Block = Anthropic.ContentBlockParam;
type Native = {
  /** System prompt and tools in use when the message was written. */
  context: string;
  blocks: Block[];
};

export interface AnthropicConversation {
  system: string;
  tools: Anthropic.Tool[];
  messages: Anthropic.MessageParam[];
  /** To be stored with the response, see Native.context. */
  context: string;
}

/**
 * Translates the stored conversation. Messages written by Claude return exactly as they came;
 * the ones from other providers become plain text and tool calls.
 *
 * Reasoning is only valid after the same system prompt and tools it was written with, and must be
 * an unbroken run. When they change, as after an app update, the older reasoning is left out.
 */
export function toAnthropicConversation(
  history: AssistantHistoryMessage[],
  tools: ChatCompletionFunctionTool[],
  { withReasoning = true } = {}
): AnthropicConversation {
  const system = history.filter(({ role }) => role === "system").map(textOf).join("\n");
  const anthropicTools = tools.map(({ function: { name, description, parameters } }): Anthropic.Tool => ({
    name,
    description,
    input_schema: (parameters ?? { type: "object" }) as Anthropic.Tool["input_schema"],
  }));
  const context = fingerprint(JSON.stringify([system, anthropicTools]));

  const natives = history.map(readNative);
  const lastChange = withReasoning
    ? natives.findLastIndex((native) => native !== null && native.context !== context)
    : history.length;

  const messages: Anthropic.MessageParam[] = [];
  const add = (role: "user" | "assistant", blocks: Block[]) => {
    if (!blocks.length) return;
    const last = messages[messages.length - 1];
    // Tool results must be together and before any text, in the message right after the calls
    if (role === "user" && last?.role === "user") (last.content as Block[]).push(...blocks);
    else messages.push({ role, content: blocks });
  };

  history.forEach((message, index) => {
    switch (message.role) {
      case "user":
        add("user", textBlocks(textOf(message)));
        return;
      case "tool":
        add("user", [toToolResult(message.tool_call_id, textOf(message))]);
        return;
      case "assistant": {
        const native = natives[index];
        if (native) add("assistant", index > lastChange ? native.blocks : native.blocks.filter(isNotReasoning));
        else add("assistant", [
          ...textBlocks(textOf(message)),
          ...(message.tool_calls ?? []).filter((call) => call.type === "function").map(toToolUse),
        ]);
      }
    }
  });

  return { system, tools: anthropicTools, messages, context };
}

export function fromAnthropicMessage(message: Anthropic.Message, context: string): CompletionResult {
  const { usage, stop_reason } = message;
  const text = message.content.flatMap((block) => block.type === "text" ? [block.text] : []).join("\n").trim();
  const calls = message.content.flatMap((block): ChatCompletionMessageFunctionToolCall[] => block.type === "tool_use" ? [{
    id: block.id,
    type: "function",
    function: { name: block.name, arguments: JSON.stringify(block.input ?? {}) },
  }] : []);
  const outcome = toOutcome(stop_reason);

  return {
    model: message.model,
    servedBy: "Anthropic",
    message: { content: text || null, tool_calls: calls.length ? calls : undefined },
    outcome,
    usage: {
      prompt_tokens: usage.input_tokens + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0),
      completion_tokens: usage.output_tokens,
      prompt_tokens_details: { cached_tokens: usage.cache_read_input_tokens ?? 0 },
    },
    native: outcome === "complete" && message.content.length
      ? { provider: "anthropic", content: JSON.stringify({ context, blocks: message.content }) }
      : undefined,
  };
}

/** A reason created after this version is treated as an incomplete response, so nothing runs by mistake. */
function toOutcome(reason: Anthropic.Message["stop_reason"]): CompletionResult["outcome"] {
  switch (reason) {
    case "end_turn":
    case "stop_sequence":
    case "tool_use":
      return "complete";
    case "refusal":
      return "refused";
    default:
      return "truncated";
  }
}

function readNative({ native }: AssistantHistoryMessage): Native | null {
  if (native?.provider !== "anthropic") return null;
  try {
    return JSON.parse(native.content) as Native;
  } catch {
    return null;
  }
}

function isNotReasoning(block: Block): boolean {
  return block.type !== "thinking" && block.type !== "redacted_thinking";
}

function textOf({ content }: AssistantHistoryMessage): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => "text" in part ? part.text : "").filter(Boolean).join("\n");
}

function textBlocks(text: string): Block[] {
  return text.trim() ? [{ type: "text", text }] : [];
}

/** The API accepts fewer characters than other providers use in their ids. */
function toToolId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, "_");
}

function toToolUse(call: ChatCompletionMessageFunctionToolCall): Block {
  return { type: "tool_use", id: toToolId(call.id), name: call.function.name, input: parseObject(call.function.arguments) ?? {} };
}

function toToolResult(callId: string, content: string): Block {
  return {
    type: "tool_result",
    tool_use_id: toToolId(callId),
    content,
    ...(parseObject(content)?.success === false ? { is_error: true } : {}),
  };
}

function parseObject(json: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(json);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/** Detects changes only; it does not need to resist forgery. */
function fingerprint(text: string): string {
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
  return `${text.length}-${hash.toString(36)}`;
}
