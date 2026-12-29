import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@configs", () => ({ getCurrentUser: () => null }));
vi.mock("@repositories", () => ({ default: vi.fn() }));
vi.mock("./createOpenAIClient", () => ({ createOpenAIClient: vi.fn(), clearOpenRouterSessionCache: vi.fn() }));

import { AiCallContext } from "@models";
import { setInstance } from "@resourceUse";
import { ProjectStorage } from "@utils/ProjectStorage";
import AssistantController, { MAX_STEPS_WITHOUT_USER, type QuestionKind } from "./AssistantController";
import { clearOpenRouterSessionCache, createOpenAIClient } from "./createOpenAIClient";
import { MONTHLY_LIMIT_REACHED_MESSAGE } from "./costControl";
import { getAssistantMessages } from "./assistantMessages";
import { OpenRouterProvider } from "./services/openRouterProvider";
import { createRepositories } from "./tools/testRepositories";

type Call = [name: string, args: Record<string, unknown> | string];
type Step = Call[] | Error;

let repos: ReturnType<typeof createRepositories>;
let lastContext: AiCallContext;
const asked: { message: string; kind: QuestionKind }[] = [];
const finish: Call = ["finish_conversation", { title: "Título", summary: "Resumo" }];
const rename: Call = ["accounts_update", { id: "acc1", name: "Outra" }];

function create(steps: Step[], ask: (message: string, kind: QuestionKind) => Promise<string> = async () => "sim") {
  const sent: any[] = [];
  const completion = vi.fn(async (params: any, _options?: { signal: AbortSignal }) => {
    sent.push(JSON.parse(JSON.stringify(params)));
    const step = steps[Math.min(sent.length, steps.length) - 1];
    if (step instanceof Error) throw step;
    return {
      model: params.model,
      usage: { prompt_tokens: 10, completion_tokens: 1 },
      choices: [{ message: { role: "assistant", content: null, tool_calls: step.map(([name, args], i) => ({
        id: `${name}-${sent.length}-${i}`, type: "function",
        function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) },
      })) } }],
    };
  });
  vi.mocked(createOpenAIClient).mockResolvedValue({ chat: { completions: { create: completion } } } as any);
  const provider = new OpenRouterProvider();
  const onNavigate = vi.fn();
  const onContextChanged = vi.fn((context: AiCallContext) => { lastContext = context; });
  const controller = new AssistantController(
    (message, kind) => { asked.push({ message, kind }); return ask(message, kind); },
    vi.fn(), onNavigate, onContextChanged, vi.fn(), "gpt-5.4-mini", repos.asRepositories, () => provider,
  );
  return { controller, sent, onNavigate, onContextChanged, completion };
}

const contents = (request: any) => request.messages.map(({ content }: any) => String(content));
const lastResult = (request: any) => JSON.parse(request.messages.filter(({ role }: any) => role === "tool").at(-1).content);
const lastMessage = () => lastContext.history.at(-1) as { role: string; content: string };

beforeEach(() => {
  repos = createRepositories();
  asked.length = 0;
  setInstance({ currentUse: {}, add: vi.fn() });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(clearOpenRouterSessionCache).mockClear();
});
afterEach(() => {
  setInstance(null);
  vi.restoreAllMocks();
});

describe("confirmation", () => {
  it("changes an existing record only after an explicit yes", async () => {
    const { controller, sent } = create([[rename], [finish]]);
    await controller.run("renomeia", "pt-BR");
    expect(asked).toEqual([{ kind: "confirm", message: expect.stringContaining("Nome: Conta A → Outra") }]);
    expect(repos.accounts.stored("acc1")?.name).toBe("Outra");
    expect(lastResult(sent[1])).toMatchObject({ success: true });
  });

  it.each(["não", "sim, mas muda para Nubank", ""])("does nothing and passes the reply on when it is %j", async (reply) => {
    const { controller, sent } = create([[["accounts_delete_by_id", { id: "acc1" }]], [finish]], async () => reply);
    await controller.run("apaga", "pt-BR");
    expect(repos.accounts.delete).not.toHaveBeenCalled();
    expect(lastResult(sent[1])).toMatchObject({ success: false, errors: expect.stringContaining(`"${reply}"`) });
  });

  it.each([["sim", 1], ["não", 0]])("downloads the missing history only when the reply is %s", async (reply, downloads) => {
    const { controller } = create([[["download_history", { domains: ["accountTransactions"] }]], [finish]], async () => reply);
    await controller.run("procura", "pt-BR");
    expect(asked[0].message).toContain("Posso baixar do servidor");
    expect(repos.accountTransactions.walk).toHaveBeenCalledTimes(downloads);
  });

  it("creates without asking", async () => {
    const { controller } = create([[["accounts_create", { name: "Nova", bankId: "bank1", type: "CURRENT" }]], [finish]]);
    await controller.run("cria", "pt-BR");
    expect(asked).toEqual([]);
    expect(repos.accounts.saveAll).toHaveBeenCalledTimes(1);
  });

  it("does not ask when the call is invalid", async () => {
    const { controller } = create([[["accounts_update", { id: "missing", name: "x" }]], [finish]]);
    await controller.run("renomeia", "pt-BR");
    expect(asked).toEqual([]);
  });

  it("cancels the action when the user leaves the conversation", async () => {
    let answer = (_: string) => {};
    const { controller, sent, onContextChanged } = create([[rename]], () => new Promise((resolve) => { answer = resolve; }));
    const running = controller.run("renomeia", "pt-BR");
    await vi.waitFor(() => expect(asked).toHaveLength(1));

    controller.startNewConversation();
    onContextChanged.mockClear();
    answer("sim");
    await running;
    expect(repos.accounts.saveAll).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
    expect(onContextChanged).not.toHaveBeenCalled();
  });
});

describe("failures", () => {
  it("does not finish when an action of the same response failed", async () => {
    const { controller, sent } = create([[finish, ["accounts_update", { id: "missing", name: "x" }]], [finish]]);
    await controller.run("renomeia", "pt-BR");
    expect(sent).toHaveLength(2);
    expect(lastResult(sent[1])).toMatchObject({ success: false, errors: expect.stringContaining("Not finished: accounts_update") });
    expect(lastContext.finishReason).toBe("finished_by_assistant");
  });

  it("does not finish when the write is refused", async () => {
    repos.accounts.writeError = new Error("permission-denied");
    const { controller, sent } = create([[rename, finish], [finish]]);
    await controller.run("renomeia", "pt-BR");
    expect(sent).toHaveLength(2);
  });

  it.each<[string, Call]>([
    ["malformed arguments", ["accounts_update", '{"id":']],
    ["arguments that are not an object", ["accounts_update", "[]"]],
    ["an invalid date", ["creditCardsTransactions_create", { cardId: "card1", value: -1, description: "x", date: "2026-12-99" }]],
    ["an unknown tool", ["nope", {}]],
  ])("lets the model correct %s", async (_, call) => {
    const { controller, sent } = create([[call], [finish]]);
    const result = await controller.run("oi", "pt-BR");
    expect(lastResult(sent[1]).success).toBe(false);
    expect(result.warnings).toEqual([]);
  });

  it("survives a tool that throws", async () => {
    repos.accounts.getCache = () => { throw new Error("boom"); };
    const { controller, sent } = create([[["accounts_count", {}]], [finish]]);
    await controller.run("oi", "pt-BR");
    expect(lastResult(sent[1])).toMatchObject({ success: false, errors: expect.stringContaining("boom") });
  });

  it("stops when the same call keeps failing", async () => {
    const { controller, sent } = create([[["accounts_update", { id: "missing" }]]]);
    await controller.run("oi", "pt-BR");
    expect(sent).toHaveLength(3);
    expect(lastMessage()).toMatchObject({ role: "assistant", content: getAssistantMessages().stepLimit });
  });

  it("stops after too many steps without hearing from the user", async () => {
    const { controller, sent } = create([[["accounts_count", {}]]]);
    await controller.run("oi", "pt-BR");
    expect(sent).toHaveLength(MAX_STEPS_WITHOUT_USER);
  });

  it("does not count the steps of a long conversation with answers", async () => {
    const turns = Array.from({ length: MAX_STEPS_WITHOUT_USER + 5 }, (): Step => [["ask_to_user", { message: "E agora?" }]]);
    const { controller, sent } = create([...turns, [finish]]);
    await controller.run("oi", "pt-BR");
    expect(sent).toHaveLength(turns.length + 1);
  });

  it("shows the spending limit in the conversation", async () => {
    const expensive = new AiCallContext("big", "gpt-5.4");
    expensive.tokens = { input: 1e7, cachedInput: 0, output: 0 };
    expensive.finishedAt = new Date();
    repos.aiCalls.getAll.mockResolvedValue([expensive]);
    const { controller, sent } = create([[finish]]);
    await controller.run("oi", "pt-BR");
    expect(sent).toHaveLength(0);
    expect(lastMessage().content).toBe(MONTHLY_LIMIT_REACHED_MESSAGE);
  });

  it.each([[429, false], [500, false], [401, true]])("on error %i keeps the encryption session (new AI key: %s)", async (status, renewsKey) => {
    const key = `${ProjectStorage.PREFIX}crypto.secretHash.user`;
    sessionStorage.setItem(key, "hash");
    const { controller } = create([Object.assign(new Error("failed"), { status })]);
    await controller.run("oi", "pt-BR");
    expect(sessionStorage.getItem(key)).toBe("hash");
    expect(vi.mocked(clearOpenRouterSessionCache).mock.calls.length > 0).toBe(renewsKey);
    expect(lastMessage().content).toBe(getAssistantMessages().requestFailed);
  });

  it("tells the user when a queued write is refused later", async () => {
    repos.accounts.writeState = "pending";
    const { controller } = create([[rename], [["state_to_user", { message: "Pronto" }]]]);
    await controller.run("renomeia", "pt-BR");
    repos.accounts.rejectLater(["acc1"]);
    expect(lastMessage().content).toBe(getAssistantMessages().writeRejected);
  });
});

describe("conversation context", () => {
  const talk: Call = ["state_to_user", { message: "Qual conta?" }];

  it("continues the same conversation after an answer without questions", async () => {
    const { controller, sent } = create([[talk], [finish]]);
    await controller.run("primeira", "pt-BR");
    await controller.run("segunda", "pt-BR");
    expect(contents(sent[1])).toEqual(expect.arrayContaining(["primeira", "segunda"]));
  });

  it("continues after a request error", async () => {
    const { controller, sent } = create([new Error("network"), [finish]]);
    await controller.run("primeira", "pt-BR");
    await controller.run("segunda", "pt-BR");
    expect(contents(sent[1])).toContain("primeira");
  });

  it("starts from zero after finishing or when asked to", async () => {
    const { controller, sent } = create([[["list_domain_actions", { domain: "accounts" }]], [finish], [talk], [finish]]);
    await controller.run("primeira", "pt-BR");
    await controller.run("segunda", "pt-BR");
    expect(contents(sent[2])).not.toContain("primeira");
    expect(sent[2].tools).toHaveLength(sent[0].tools.length);
    expect(sent[1].tools.length).toBeGreaterThan(sent[0].tools.length);

    controller.startNewConversation();
    await controller.run("terceira", "pt-BR");
    expect(contents(sent[3])).not.toContain("segunda");
  });

  it("resumes with the current date and the tools it was using", async () => {
    const saved = new AiCallContext("old", "gpt-5.4-mini");
    saved.sharedDomains = ["accounts"];
    saved.history = [
      { role: "system", content: "prompt" },
      { role: "user", content: "Current DateTime: 2020-01-01T00:00" },
      { role: "assistant", content: null, tool_calls: [{ id: "ask", type: "function", function: { name: "ask_to_user", arguments: '{"message":"?"}' } }] },
    ];
    const { controller, sent } = create([[finish]]);
    controller.openConversation(saved);
    await controller.run("hoje", "pt-BR");
    expect(lastResult(sent[0])).toMatchObject({ result: "hoje", notice: expect.stringContaining(String(new Date().getFullYear())) });
    expect(sent[0].tools.map((tool: any) => tool.function.name)).toContain("accounts_update");
  });

  it("does not execute a pending confirmation when the conversation is resumed", async () => {
    const saved = new AiCallContext("old", "gpt-5.4-mini");
    saved.history = [
      { role: "system", content: "prompt" },
      { role: "assistant", content: null, tool_calls: [{ id: "u", type: "function", function: { name: rename[0], arguments: JSON.stringify(rename[1]) } }] },
    ];
    const { controller, sent } = create([[finish]]);
    controller.openConversation(saved);
    await controller.run("sim", "pt-BR");
    expect(repos.accounts.saveAll).not.toHaveBeenCalled();
    expect(lastResult(sent[0]).success).toBe(false);
    expect(contents(sent[0])).toContain("sim");
  });

  it("forgets the opened conversation when a new one is started", async () => {
    const saved = new AiCallContext("old", "gpt-5.4-mini");
    saved.history = [{ role: "user", content: "assunto antigo" }];
    const { controller, sent } = create([[finish]]);
    controller.openConversation(saved);
    controller.startNewConversation();
    await controller.run("novo", "pt-BR");
    expect(contents(sent[0])).not.toContain("assunto antigo");
  });

  it("sends only the fields the provider needs", async () => {
    const { controller, sent } = create([[["accounts_count", {}]], [finish]]);
    await controller.run("oi", "pt-BR");
    for (const message of sent[1].messages) {
      expect(message).not.toHaveProperty("processing");
      expect(message).not.toHaveProperty("available_tools");
    }
    expect(lastContext.history.some((entry) => entry.processing)).toBe(true);
  });
});
