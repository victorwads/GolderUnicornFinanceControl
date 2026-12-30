import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@configs", () => ({ getCurrentUser: () => null }));
const session = vi.hoisted(() => ({ hash: null as null | { hex: string; buffer: ArrayBuffer } }));
vi.mock("@repositories", () => ({
  default: vi.fn(),
  getCurrentRepositoryUserId: () => "user",
  CryptoPassRepository: { ENCRYPTION_VERSION: 1, getSyncHash: () => session.hash },
}));
vi.mock("../createOpenAIClient", () => ({ createOpenAIClient: vi.fn(), clearOpenRouterSessionCache: vi.fn() }));

import { AiCallContext } from "@models";
import { setInstance } from "@resourceUse";
import { ProjectStorage } from "@utils/ProjectStorage";
import Encryptor from "../../../data/crypt/Encryptor";
import AssistantController from "../AssistantController";
import { createOpenAIClient } from "../createOpenAIClient";
import { getAssistantMessages } from "../assistantMessages";
import { createRepositories } from "../tools/testRepositories";
import { setAnthropicModel, setSelectedProvider } from "./aiProviderSettings";
import { readAnthropicKey, removeAnthropicKey, saveAnthropicKey } from "./anthropicKey";
import { listAnthropicModels } from "./anthropicProvider";

const KEY = "sk-ant-test-not-a-real-key";
const MODEL = "claude-test-model";
type Block = Record<string, unknown>;

let repos: ReturnType<typeof createRepositories>;
let addUse: ReturnType<typeof vi.fn>;
let replies: (() => Response | Promise<Response>)[];
let requests: { url: string; headers: Headers; body: any }[];
let lastContext: AiCallContext;

const json = (body: unknown, status = 200, headers = {}) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json", "request-id": "req_1", ...headers },
});
const reply = (content: Block[], stop_reason = "tool_use") => () => json({
  id: "msg_1", type: "message", role: "assistant", model: MODEL, content, stop_reason, stop_sequence: null, stop_details: null,
  usage: { input_tokens: 10, cache_creation_input_tokens: 200, cache_read_input_tokens: 3000, output_tokens: 50 },
});
const failure = (status: number, type: string, error: object = {}) => () => json(
  { type: "error", error: { type, message: "Some message", ...error }, request_id: "req_1" }, status, { "x-should-retry": "false" });
const thinking = (signature: string): Block => ({ type: "thinking", thinking: "", signature });
const use = (id: string, name: string, input: object = {}): Block => ({ type: "tool_use", id, name, input });
const finish = use("toolu_end", "finish_conversation", { title: "T", summary: "S" });

function createController(ask = async () => "sim") {
  return new AssistantController(ask, vi.fn(), vi.fn(), (context) => { lastContext = context; }, vi.fn(), "gpt-5.4-mini", repos.asRepositories);
}
const lastText = () => String(lastContext.history.at(-1)?.content);

beforeEach(async () => {
  localStorage.clear();
  repos = createRepositories();
  addUse = vi.fn();
  setInstance({ currentUse: {}, add: addUse });
  session.hash = await Encryptor.createHash("password");
  replies = [];
  requests = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    requests.push({ url: String(url), headers: new Headers(init.headers), body: init.body ? JSON.parse(String(init.body)) : null });
    const next = replies.shift();
    if (!next) throw new Error("Unexpected request");
    return next();
  }));
  await saveAnthropicKey(KEY);
  setAnthropicModel({ id: MODEL, name: "Test" });
  setSelectedProvider("anthropic");
});
afterEach(() => {
  setInstance(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("key storage", () => {
  const stored = () => JSON.stringify({ ...localStorage });

  it("keeps the key encrypted and reads it back", async () => {
    expect(stored()).toContain("anthropicKey");
    expect(stored()).not.toContain(KEY);
    expect(await readAnthropicKey()).toEqual({ status: "ready", key: KEY });
  });

  it("does not save it without the encryption password", async () => {
    removeAnthropicKey();
    session.hash = null;
    expect(await saveAnthropicKey(KEY)).toBe(false);
    expect(await readAnthropicKey()).toEqual({ status: "missing" });
  });

  it("does not open it with another password", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    session.hash = await Encryptor.createHash("another");
    expect(await readAnthropicKey()).toEqual({ status: "unreadable" });
  });

  it("leaves with the other local data on logout", async () => {
    ProjectStorage.clear();
    expect(stored()).toBe("{}");
  });
});

describe("requests", () => {
  it("calls the Messages API from the browser with a stable tool list and caching", async () => {
    replies = [reply([use("a", "list_domain_actions", { domain: "accounts" })]), reply([finish])];
    await createController().run("oi", "pt-BR");

    const [first, second] = requests;
    expect(first.url).toBe("https://api.anthropic.com/v1/messages");
    expect(first.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(first.headers.get("anthropic-dangerous-direct-browser-access")).toBe("true");
    expect(first.body).toMatchObject({ model: MODEL, cache_control: { type: "ephemeral" }, system: expect.stringContaining("finance") });
    expect(first.body).not.toHaveProperty("tool_choice");
    expect(first.body).not.toHaveProperty("temperature");
    expect(first.body.tools.map(({ name }: any) => name)).toContain("accounts_update");
    expect(second.body.tools).toEqual(first.body.tools);
    expect(second.body.system).toBe(first.body.system);
  });

  it("returns every parallel result together, with errors marked, and the reasoning untouched", async () => {
    const turn = [thinking("sig"), { type: "text", text: "Vou ver" }, use("a", "accounts_count"), use("b", "accounts_update", { id: "missing", name: "x" })];
    replies = [reply(turn), reply([finish])];
    await createController().run("oi", "pt-BR");

    const messages = requests[1].body.messages;
    expect(messages.at(-2)).toEqual({ role: "assistant", content: turn });
    expect(messages.at(-1)).toEqual({ role: "user", content: [
      { type: "tool_result", tool_use_id: "a", content: expect.any(String) },
      { type: "tool_result", tool_use_id: "b", content: expect.any(String), is_error: true },
    ] });
    expect(messages.slice(0, requests[0].body.messages.length)).toEqual(requests[0].body.messages);
  });

  it("asks for confirmation before changing data, as with any provider", async () => {
    replies = [reply([use("a", "accounts_delete_by_id", { id: "acc1" })]), reply([finish])];
    await createController(async () => "não").run("apaga", "pt-BR");
    expect(repos.accounts.delete).not.toHaveBeenCalled();
  });

  it("waits for the user after a plain text answer", async () => {
    replies = [reply([{ type: "text", text: "Qual conta?" }], "end_turn"), reply([finish])];
    const controller = createController();
    await controller.run("oi", "pt-BR");
    expect(lastText()).toBe("Qual conta?");
    expect(lastContext.warnings).toEqual([]);
    await controller.run("a azul", "pt-BR");
    expect(requests[1].body.messages.at(-1).role).toBe("user");
  });

  it("records the usage without charging the app limit", async () => {
    replies = [reply([use("a", "accounts_count")]), reply([finish])];
    const expensive = new AiCallContext("big", "gpt-5.4");
    expensive.tokens = { input: 1e7, cachedInput: 0, output: 0 };
    expensive.finishedAt = new Date();
    repos.aiCalls.put(expensive);
    await createController().run("oi", "pt-BR");

    expect(addUse).toHaveBeenCalledWith({ ai: { [MODEL]: { requests: 1 } } });
    expect(addUse).toHaveBeenCalledWith({ ai: { [MODEL]: { input: 3210, cachedInput: 3000, output: 50 } } });
    expect(lastContext.provider).toBe("Anthropic");
    expect(lastContext.getCostBRL()).toBe(0);
    expect(lastContext.tokens).toEqual({ input: 6420, cachedInput: 6000, output: 100 });
    expect(lastContext.history.at(-2)).toMatchObject({ processing: { inputTokens: 3210, cachedInputTokens: 3000, outputTokens: 50 } });
    expect(repos.aiCalls.set).toHaveBeenCalledWith(lastContext, true);
  });
});

describe("changing provider in the same conversation", () => {
  it("goes to Anthropic and back", async () => {
    const openRouter: any[] = [];
    vi.mocked(createOpenAIClient).mockResolvedValue({ chat: { completions: { create: async (params: any) => {
      openRouter.push(JSON.parse(JSON.stringify(params)));
      // Without prompt_tokens_details, as models without cache answer
      return { model: "gpt-5.4-mini", usage: { prompt_tokens: 100, completion_tokens: 10 }, choices: [{ finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [
        { id: "call:1", type: "function", function: { name: "state_to_user", arguments: '{"message":"Olá"}' } },
      ] } }] };
    } } } } as any);
    const controller = createController();

    setSelectedProvider("openrouter");
    await controller.run("primeira", "pt-BR");
    setSelectedProvider("anthropic");
    replies = [reply([thinking("sig"), { type: "text", text: "Oi" }], "end_turn")];
    await controller.run("segunda", "pt-BR");
    const sent = requests[0].body.messages;
    expect(sent[1]).toEqual({ role: "assistant", content: [{ type: "tool_use", id: "call_1", name: "state_to_user", input: { message: "Olá" } }] });
    expect(sent[2].content.map(({ type }: Block) => type)).toEqual(["tool_result", "text", "text"]);
    expect(sent[2].content[0].tool_use_id).toBe("call_1");

    setSelectedProvider("openrouter");
    await controller.run("terceira", "pt-BR");
    expect(JSON.stringify(openRouter[1].messages)).not.toContain("sig");
    expect(openRouter[1].messages.some(({ content }: any) => content === "Oi")).toBe(true);
    expect(lastContext.tokens).toEqual({ input: 3410, cachedInput: 3000, output: 70 });
  });

  it("leaves out reasoning written with other instructions or tools", async () => {
    const saved = new AiCallContext("old", MODEL);
    const native = (context: string, signature: string) => ({
      provider: "anthropic", content: JSON.stringify({ context, blocks: [thinking(signature), { type: "text", text: signature }] }),
    });
    saved.history = [
      { role: "system", content: "old prompt" }, { role: "user", content: "a" },
      { role: "assistant", content: "x", native: native("old version", "x") } as any,
    ];
    replies = [reply([thinking("new"), { type: "text", text: "b" }], "end_turn"), reply([finish])];
    const controller = createController();
    controller.openConversation(saved);
    await controller.run("um", "pt-BR");
    await controller.run("dois", "pt-BR");
    expect(requests[0].body.messages[1].content).toEqual([{ type: "text", text: "x" }]);
    expect(JSON.stringify(requests[1].body.messages)).toContain('"signature":"new"');
  });

  it("tries once more without reasoning when the API refuses it", async () => {
    replies = [
      reply([thinking("sig"), use("a", "accounts_count")]),
      failure(400, "invalid_request_error", { message: "messages.1.content.0: The block is bound to a different conversation" }),
      reply([finish]),
    ];
    await createController().run("oi", "pt-BR");
    expect(requests).toHaveLength(3);
    expect(JSON.stringify(requests[2].body.messages)).not.toContain("sig");
    expect(lastContext.finishReason).toBe("finished_by_assistant");
  });
});

describe("incomplete responses", () => {
  it.each(["max_tokens", "model_context_window_exceeded", "schema_enforcement_failed", "a_future_reason"])(
    "runs nothing from a response that stopped with %s", async (reason) => {
      replies = [reply([{ type: "text", text: "Vou criar" }, use("a", "accounts_create", { name: "Nova", bankId: "bank1", type: "CURRENT" })], reason)];
      await createController().run("cria", "pt-BR");
      expect(repos.accounts.saveAll).not.toHaveBeenCalled();
      expect(lastText()).toContain(Lang.assistant.provider.responseCut);
      expect(lastContext.history.at(-1)).not.toHaveProperty("tool_calls");
    });

  it("explains a refusal", async () => {
    replies = [reply([], "refusal")];
    await createController().run("oi", "pt-BR");
    expect(lastText()).toBe(Lang.assistant.provider.responseRefused);
  });
});

describe("errors", () => {
  const { errors } = Lang.assistant.provider;

  it.each<[string, () => Response, string]>([
    ["a refused key", failure(401, "authentication_error"), errors.invalid_key],
    ["an organization that blocks browsers", failure(401, "authentication_error", { message: "CORS requests are not allowed for this Organization because of its settings" }), errors.browser_blocked],
    ["no credits", failure(402, "billing_error"), errors.billing],
    ["no permission", failure(403, "permission_error"), errors.permission],
    ["a retired model", failure(404, "not_found_error"), errors.model_unavailable],
    ["a rate limit", failure(429, "rate_limit_error"), errors.rate_limit],
    ["the spending limit", failure(429, "rate_limit_error", { details: { error_code: "enforced_spend_limit_reached" } }), errors.spend_limit],
    ["an overload", failure(529, "overloaded_error"), errors.overloaded],
    ["a server error", failure(500, "api_error"), errors.overloaded],
    ["an invalid request", failure(400, "invalid_request_error"), errors.invalid_request],
  ])("explains %s, keeps the key and does not use the other provider", async (_, response, message) => {
    vi.mocked(createOpenAIClient).mockClear();
    replies = [response];
    const result = await createController().run("oi", "pt-BR");
    expect(lastText()).toBe(message);
    expect(result.warnings).toHaveLength(1);
    expect(JSON.stringify([result, lastContext])).not.toContain(KEY);
    expect(createOpenAIClient).not.toHaveBeenCalled();
    expect(await readAnthropicKey()).toMatchObject({ status: "ready" });
  });

  it("tries again after a temporary overload", async () => {
    replies = [() => json({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }, 529, { "retry-after": "0" }), reply([finish])];
    await createController().run("oi", "pt-BR");
    expect(lastContext.finishReason).toBe("finished_by_assistant");
  });

  it.each([
    ["key", () => removeAnthropicKey(), errors.missing_key],
    ["model", () => setAnthropicModel(null), errors.missing_model],
  ])("asks for the missing %s without any request", async (_, clear, message) => {
    clear();
    await createController().run("oi", "pt-BR");
    expect(lastText()).toBe(message);
    expect(requests).toHaveLength(0);
  });

  it("continues the conversation after an error", async () => {
    replies = [failure(429, "rate_limit_error"), reply([finish])];
    const controller = createController();
    await controller.run("primeira", "pt-BR");
    await controller.run("segunda", "pt-BR");
    expect(JSON.stringify(requests[1].body.messages)).toContain("primeira");
    expect(requests[1].body.messages.at(-1).role).toBe("user");
  });

  it("ends the request with a user message after a notice from the app", async () => {
    repos.accounts.writeState = "pending";
    replies = [reply([use("a", "accounts_update", { id: "acc1", name: "Outra" })]), () => {
      repos.accounts.rejectLater(["acc1"]);
      return reply([use("b", "accounts_count")])();
    }, reply([finish])];
    await createController().run("renomeia", "pt-BR");
    const { messages } = requests[2].body;
    expect(messages.at(-1).role).toBe("user");
    expect(JSON.stringify(messages.at(-2))).toContain(getAssistantMessages().writeRejected);
  });
});

describe("model list", () => {
  it("follows the pages of the API", async () => {
    const page = (id: string, has_more: boolean) => () => json({ data: [{ type: "model", id, display_name: `Name ${id}` }], has_more, first_id: id, last_id: id });
    replies = [page("claude-b", true), page("claude-a", false)];
    expect(await listAnthropicModels(KEY)).toEqual([{ id: "claude-b", name: "Name claude-b" }, { id: "claude-a", name: "Name claude-a" }]);
    expect(requests[1].url).toContain("after_id=claude-b");
  });
});
