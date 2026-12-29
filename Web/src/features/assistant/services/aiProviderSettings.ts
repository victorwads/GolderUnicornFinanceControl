import { ProjectStorage } from "@utils/ProjectStorage";

import type { AiProviderId, AiProviderModel } from "../models/aiProvider";

const PROVIDER_KEY = "assistant_provider";
const ANTHROPIC_MODEL_KEY = "assistant_anthropic_model";

export function getSelectedProvider(): AiProviderId {
  return ProjectStorage.get(PROVIDER_KEY) === "anthropic" ? "anthropic" : "openrouter";
}

export function setSelectedProvider(provider: AiProviderId): void {
  ProjectStorage.set(PROVIDER_KEY, provider);
}

export function getAnthropicModel(): AiProviderModel | null {
  try {
    const model = JSON.parse(ProjectStorage.get(ANTHROPIC_MODEL_KEY) ?? "null");
    return typeof model?.id === "string" ? model : null;
  } catch {
    return null;
  }
}

export function setAnthropicModel(model: AiProviderModel | null): void {
  if (model) ProjectStorage.set(ANTHROPIC_MODEL_KEY, JSON.stringify(model));
  else ProjectStorage.remove(ANTHROPIC_MODEL_KEY);
}
