import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@configs", () => ({ getCurrentUser: () => null }));
const repositories = vi.hoisted(() => ({ current: null as any }));
vi.mock("@repositories", () => ({ default: () => repositories.current }));
vi.mock("./createOpenAIClient", () => ({ createOpenAIClient: vi.fn(), clearOpenRouterSessionCache: vi.fn() }));

import { AiCallContext } from "@models";
import { setInstance } from "@resourceUse";
import { AssistantProvider, useAssistantContext } from "./AssistantContext";
import { createOpenAIClient } from "./createOpenAIClient";
import { createRepositories } from "./tools/testRepositories";

(globalThis as any).CurrentLangInfo = { short: "pt-BR" };

let repos: ReturnType<typeof createRepositories>;
let sent: any[];

function setup() {
  sent = [];
  const steps = [
    { name: "accounts_delete_by_id", arguments: '{"id":"acc1"}' },
    { name: "finish_conversation", arguments: '{"title":"t","summary":"s"}' },
  ];
  vi.mocked(createOpenAIClient).mockResolvedValue({ chat: { completions: { create: async (params: any) => {
    sent.push(JSON.parse(JSON.stringify(params)));
    const step = steps[Math.min(sent.length, steps.length) - 1];
    return { model: params.model, choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: `c${sent.length}`, type: "function", function: step }] } }] };
  } } } } as any);
  const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter><AssistantProvider>{children}</AssistantProvider></MemoryRouter>;
  return renderHook(() => useAssistantContext(), { wrapper }).result;
}

const QUESTION = "Posso excluir conta “Conta A”?";
const lastText = (result: { current: ReturnType<typeof useAssistantContext> }) => (result.current.history.at(-1) as { content?: string })?.content ?? "";

async function askToDelete() {
  const result = setup();
  act(() => result.current.sendUserAnswer("apaga a conta A"));
  await waitFor(() => expect(lastText(result)).toContain(QUESTION));
  expect(result.current.processing).toBe(false);
  return result;
}

const otherConversation = () => {
  const context = new AiCallContext("other", "gpt-5.4-mini");
  context.history = [{ role: "user", content: "outra conversa" }];
  return { id: "other", context, entries: [], finishReason: "in_progress" } as any;
};

beforeEach(() => {
  repos = createRepositories();
  repositories.current = repos.asRepositories;
  setInstance({ currentUse: {}, add: vi.fn() });
});

describe("answers and conversations", () => {
  it("shows the confirmation and executes after yes", async () => {
    const result = await askToDelete();
    act(() => result.current.sendUserAnswer("sim"));
    await waitFor(() => expect(result.current.isFinished).toBe(true));
    expect(repos.accounts.delete).toHaveBeenCalledWith("acc1");
    expect(lastText(result)).not.toContain(QUESTION);
    expect(result.current.processing).toBe(false);
  });

  it("does not send the answer to the conversation the user left", async () => {
    const result = await askToDelete();
    act(() => result.current.openWithConversation(otherConversation()));
    expect(lastText(result)).not.toContain(QUESTION);

    act(() => result.current.sendUserAnswer("sim"));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(repos.accounts.delete).not.toHaveBeenCalled();
    expect(sent[1].messages.map(({ content }: any) => content)).toEqual(expect.arrayContaining(["outra conversa", "sim"]));
    expect(result.current.conversationId).toBe("other");
  });

  it("starts a new conversation without anything from the opened one", async () => {
    const result = await askToDelete();
    act(() => result.current.openWithConversation(otherConversation()));
    act(() => result.current.startNewConversation());
    act(() => result.current.sendUserAnswer("novo assunto"));
    await waitFor(() => expect(sent).toHaveLength(2));
    const contents = sent[1].messages.map(({ content }: any) => content);
    expect(contents).not.toContain("outra conversa");
    expect(contents).not.toContain("apaga a conta A");
    expect(repos.accounts.delete).not.toHaveBeenCalled();
  });
});
