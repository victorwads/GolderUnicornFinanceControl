import { useEffect, useState } from "react";

import { AiProviderError, type AiProviderId, type AiProviderModel } from "@features/assistant/models/aiProvider";
import {
  getAnthropicModel,
  getSelectedProvider,
  setAnthropicModel,
  setSelectedProvider,
} from "@features/assistant/services/aiProviderSettings";
import { readAnthropicKey, removeAnthropicKey, saveAnthropicKey } from "@features/assistant/services/anthropicKey";
import { listAnthropicModels } from "@features/assistant/services/anthropicProvider";
import type { AiProviderSettingsViewModel } from "@layouts/settings/AiProviderSettings";
import getRepositories from "@repositories";
import { ResourceUseChannel } from "@resourceUse";

export function useAiProviderModel(): AiProviderSettingsViewModel {
  const [provider, setProvider] = useState<AiProviderId>(() => getSelectedProvider());
  const [hasKey, setHasKey] = useState(false);
  const [keyDraft, setKeyDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<AiProviderSettingsViewModel["message"]>(null);
  const [selected, setSelected] = useState<AiProviderModel | null>(() => getAnthropicModel());
  const [models, setModels] = useState<AiProviderModel[]>([]);
  const [usage, setUsage] = useState(() => getAnthropicUsage());

  const run = async (action: () => Promise<string | null>) => {
    setBusy(true);
    setMessage(null);
    try {
      const text = await action();
      if (text) setMessage({ text, isError: false });
    } catch (error) {
      const kind = error instanceof AiProviderError ? error.kind : "unknown";
      setMessage({ text: Lang.assistant.provider.errors[kind], isError: true });
    } finally {
      setBusy(false);
    }
  };

  const loadModels = async (key: string) => {
    const available = await listAnthropicModels(key);
    setModels(available);
    // The account may no longer have the model: the person must choose another, not the app
    if (selected && !available.some(({ id }) => id === selected.id)) {
      setSelected(null);
      setAnthropicModel(null);
    }
  };

  const readKey = async (): Promise<string> => {
    const stored = await readAnthropicKey();
    if (stored.status === "ready") return stored.key;
    throw new AiProviderError("anthropic", stored.status === "missing" ? "missing_key" : "unreadable_key");
  };

  useEffect(() => {
    if (provider !== "anthropic") return;
    void run(async () => {
      const stored = await readAnthropicKey();
      setHasKey(stored.status !== "missing");
      if (stored.status !== "missing") await loadModels(await readKey());
      return null;
    });
  }, [provider]);

  useEffect(() => ResourceUseChannel.subscribe(() => setUsage(getAnthropicUsage())), []);

  return {
    provider,
    onProviderChange: (value) => {
      const next: AiProviderId = value === "anthropic" ? "anthropic" : "openrouter";
      setSelectedProvider(next);
      setProvider(next);
      setMessage(null);
      setKeyDraft("");
    },
    hasKey,
    keyDraft,
    onKeyDraftChange: setKeyDraft,
    onSaveKey: () => {
      const key = keyDraft.trim();
      if (!key || busy) return;
      void run(async () => {
        await loadModels(key);
        if (!await saveAnthropicKey(key)) {
          setMessage({ text: Lang.assistant.provider.encryptionRequired, isError: true });
          return null;
        }
        setHasKey(true);
        setKeyDraft("");
        return Lang.assistant.provider.keySaved;
      });
    },
    onTestKey: () => void run(async () => {
      await loadModels(await readKey());
      return Lang.assistant.provider.keyWorks;
    }),
    onRemoveKey: () => {
      removeAnthropicKey();
      setAnthropicModel(null);
      setSelectedProvider("openrouter");
      setSelected(null);
      setModels([]);
      setHasKey(false);
      setKeyDraft("");
      setProvider("openrouter");
      setMessage({ text: Lang.assistant.provider.keyRemoved, isError: false });
    },
    busy,
    message,
    // The saved choice stays visible while the list loads or when it fails
    models: selected && !models.some(({ id }) => id === selected.id) ? [selected, ...models] : models,
    selectedModel: selected?.id ?? "",
    onModelChange: (id) => {
      const model = models.find((item) => item.id === id);
      if (!model) return;
      setSelected(model);
      setAnthropicModel(model);
    },
    usage,
    createKeyUrl: "https://platform.claude.com/keys/api-keys",
    pricingUrl: "https://platform.claude.com/docs/en/about-claude/pricing",
  };
}

/** Requests made with the person's key are the only ones recorded with the plain Claude model id. */
function getAnthropicUsage(): AiProviderSettingsViewModel["usage"] {
  const format = (value: unknown) => Number(value ?? 0).toLocaleString(CurrentLangInfo.short);
  return Object.entries(getRepositories().resourcesUse.currentUse.ai ?? {})
    .filter(([name]) => name.startsWith("claude-"))
    .map(([name, use]) => ({
      name,
      requests: format(use?.requests),
      input: format(use?.input),
      cached: format(use?.cachedInput),
      output: format(use?.output),
    }));
}
