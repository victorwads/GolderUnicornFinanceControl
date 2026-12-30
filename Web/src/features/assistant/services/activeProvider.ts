import type { AssistantProvider } from "../models/aiProvider";
import { getSelectedProvider } from "./aiProviderSettings";
import { AnthropicProvider } from "./anthropicProvider";
import { OpenRouterProvider } from "./openRouterProvider";

const providers = {
  openrouter: new OpenRouterProvider(),
  anthropic: new AnthropicProvider(),
};

/** Read before each request, so a change in the settings is valid from the next one. */
export function getActiveProvider(): AssistantProvider {
  return providers[getSelectedProvider()];
}
