import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const key = vi.hoisted(() => ({ value: null as string | null, canSave: true }));
const listModels = vi.hoisted(() => vi.fn());
vi.mock("@repositories", () => ({ default: () => ({ resourcesUse: { currentUse: { ai: {
  "claude-a": { requests: 2, input: 1500, cachedInput: 1000, output: 30 },
  "gpt-5.4-mini": { requests: 9 },
} } } }) }));
vi.mock("@features/assistant/services/anthropicKey", () => ({
  readAnthropicKey: async () => key.value ? { status: "ready", key: key.value } : { status: "missing" },
  saveAnthropicKey: async (value: string) => { if (key.canSave) key.value = value; return key.canSave; },
  removeAnthropicKey: () => { key.value = null; },
}));
vi.mock("@features/assistant/services/anthropicProvider", () => ({ listAnthropicModels: listModels }));

import { AiProviderError } from "@features/assistant/models/aiProvider";
import { getAnthropicModel, getSelectedProvider, setAnthropicModel, setSelectedProvider } from "@features/assistant/services/aiProviderSettings";
import AiProviderSettings from "@layouts/settings/AiProviderSettings";
import { useAiProviderModel } from "./AiProvider.model";

(globalThis as any).CurrentLangInfo = { short: "pt-BR" };
const LocalLang = Lang.assistant.provider;
const Screen = () => <AiProviderSettings model={useAiProviderModel()} />;
const button = (name: string) => screen.getByRole("button", { name });

beforeEach(() => {
  localStorage.clear();
  key.value = null;
  key.canSave = true;
  listModels.mockReset().mockResolvedValue([{ id: "claude-a", name: "Claude A" }]);
});

describe("AI provider settings", () => {
  it("uses the app provider until the person chooses another", () => {
    render(<Screen />);
    expect(getSelectedProvider()).toBe("openrouter");
    expect(screen.queryByLabelText(LocalLang.keyLabel)).toBeNull();
    expect(listModels).not.toHaveBeenCalled();
  });

  it("explains cost and privacy, tests the key and saves it without showing it", async () => {
    render(<Screen />);
    await userEvent.click(screen.getByLabelText(new RegExp(LocalLang.anthropicName)));
    expect(screen.getByText(LocalLang.notice)).toBeTruthy();

    const input = screen.getByLabelText(LocalLang.keyLabel) as HTMLInputElement;
    expect(input.type).toBe("password");
    await userEvent.type(input, " my-key ");
    await userEvent.click(button(LocalLang.testAndSave));
    await screen.findByText(LocalLang.keySaved);
    expect(listModels).toHaveBeenCalledWith("my-key");
    expect(key.value).toBe("my-key");
    expect(input.value).toBe("");
    expect(getAnthropicModel()).toBeNull();
    expect(screen.getByText(/1\.500/)).toBeTruthy();
    expect(screen.queryByText(/gpt-5/)).toBeNull();
  });

  it("does not save a refused key", async () => {
    setSelectedProvider("anthropic");
    listModels.mockRejectedValue(new AiProviderError("anthropic", "invalid_key", 401));
    render(<Screen />);
    await userEvent.type(screen.getByLabelText(LocalLang.keyLabel), "wrong");
    await userEvent.click(button(LocalLang.testAndSave));
    await screen.findByText(LocalLang.errors.invalid_key);
    expect(key.value).toBeNull();
  });

  it("warns when the key cannot be encrypted", async () => {
    setSelectedProvider("anthropic");
    key.canSave = false;
    render(<Screen />);
    await userEvent.type(screen.getByLabelText(LocalLang.keyLabel), "my-key");
    await userEvent.click(button(LocalLang.testAndSave));
    await screen.findByText(LocalLang.encryptionRequired);
    expect(screen.queryByRole("button", { name: LocalLang.remove })).toBeNull();
  });

  it("asks for another model when the saved one is no longer available", async () => {
    setSelectedProvider("anthropic");
    key.value = "my-key";
    setAnthropicModel({ id: "claude-old", name: "Old" });
    render(<Screen />);
    await waitFor(() => expect(getAnthropicModel()).toBeNull());
    expect(screen.getByText(LocalLang.modelPlaceholder)).toBeTruthy();
  });

  it("removes the key, says so and goes back to the app provider", async () => {
    setSelectedProvider("anthropic");
    key.value = "my-key";
    render(<Screen />);
    await waitFor(() => expect((button(LocalLang.remove) as HTMLButtonElement).disabled).toBe(false));
    await userEvent.click(button(LocalLang.remove));
    expect(key.value).toBeNull();
    expect(getSelectedProvider()).toBe("openrouter");
    expect(screen.getByText(LocalLang.keyRemoved)).toBeTruthy();
  });
});
