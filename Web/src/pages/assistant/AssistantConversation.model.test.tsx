import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const app = vi.hoisted(() => ({ aiCalls: null as any }));
vi.mock("@repositories", () => ({ default: () => ({ aiCalls: app.aiCalls }) }));
vi.mock("@features/assistant/AssistantContext", () => ({ useAssistantContext: () => ({ openWithConversation: vi.fn() }) }));
vi.mock("@features/assistant/AssistantController", () => ({ getAssistantModel: () => "gpt-6-luna" }));
vi.mock("@pages/settings/developerOptions", () => ({ isDeveloperOptionsEnabled: () => false }));

import { AiCallContext } from "@models";
import AssistantConversationPage from "./AssistantConversation.page";

const conversation = () => {
  const context = new AiCallContext("c1", "gpt-5.4");
  context.title = "Contas de maio";
  context.tokens = { input: 100000, cachedInput: 0, output: 0 };
  return context;
};

/** `found` is what loadById() answers; only a found one is in memory. */
function open(found: AiCallContext | undefined | null) {
  app.aiCalls = {
    loadById: vi.fn(async () => found),
    getLocalById: () => found ?? undefined,
    addUpdatedEventListenner: () => () => {},
  };
  return render(
    <MemoryRouter initialEntries={["/assistant/c1"]}>
      <Routes>
        <Route path="/assistant" element={<p>lista</p>} />
        <Route path="/assistant/:conversationId" element={<AssistantConversationPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => { vi.stubGlobal("CurrentLangInfo", { short: "pt-BR" }); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("a conversation of the history", () => {
  it("says it was not found, without inventing one, and goes back", async () => {
    open(undefined);

    await screen.findByText(Lang.visual.assistant.conversationNotFound);
    expect(screen.queryByText(/empty|gpt-|R\$/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: Lang.visual.assistant.backToHistory }));
    await screen.findByText("lista");
  });

  it("says that without connection it may not be on this device", async () => {
    open(null);

    await screen.findByText(Lang.visual.assistant.conversationUnavailableDescription);
    expect(screen.queryByText(Lang.visual.assistant.conversationNotFound)).toBeNull();
  });

  it("shows the conversation with the cost in the currency format", async () => {
    const found = conversation();
    open(found);

    await screen.findByText("Contas de maio");
    expect(screen.getByText(/R\$/).textContent).toMatch(/R\$\s\d+,\d{2}$/);
  });
});
