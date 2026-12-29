import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";

import { AiCallContext } from "@models";
import type { Repositories } from "@repositories";
import getRepositories from "@repositories";
import { getAssistantModel } from "@features/assistant/AssistantController";
import { useAssistantContext } from "@features/assistant/AssistantContext";
import { isDeveloperOptionsEnabled } from "@pages/settings/developerOptions";
import {
  AssistantHistoryDetailRoute,
  AssistantHistoryDetailViewModel,
  ToAssistantListRoute,
} from "@layouts/assistant/AssistantHistoryDetail";
import { buildAssistantHistoryConversation } from "./assistantHistoryAdapter";

export function useAssistantConversationModel(): AssistantHistoryDetailViewModel {
  const router = useNavigate();
  const { conversationId } = useParams<{ conversationId?: string }>();
  const repositories = useRepositories();
  const { openWithConversation } = useAssistantContext();
  // A new array on each change, as the instance of the conversation may be the same
  const [[context], setContext] = useState<AiCallContext[]>([]);
  const isDeveloperMode = isDeveloperOptionsEnabled();

  useEffect(() => {
    if (!repositories || !conversationId) return;

    let cancelled = false;
    const show = (found?: AiCallContext) => { if (!cancelled) setContext(found ? [found] : []); };
    const sync = () => show(repositories.aiCalls.getLocalById(conversationId));
    sync();
    repositories.aiCalls.loadById(conversationId).then(show).catch(sync);
    const unsubscribe = repositories.aiCalls.addUpdatedEventListenner(sync);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [repositories, conversationId]);

  // The instance may be the same after a change, so it is built again on every render
  const selectedConversation = context?.id === conversationId && context?.version === 2
    ? buildAssistantHistoryConversation(context)
    : undefined;

  function navigate(route: AssistantHistoryDetailRoute) {
    switch (true) {
      case route instanceof ToAssistantListRoute:
        router("/assistant");
        break;
      default:
        console.warn("Unknown route type", route);
        break;
    }
  }

  return {
    navigate,
    conversation: selectedConversation ?? createEmptyConversation(),
    isDeveloperMode,
    canResumeConversation: selectedConversation
      ? !selectedConversation.finishReason.startsWith("finished_by_assistant")
      : false,
    onResumeConversation: () => {
      if (!selectedConversation) return;
      openWithConversation(selectedConversation);
      router("/");
    },
  };
}

function createEmptyConversation() {
  const context = new AiCallContext(
    "empty",
    getAssistantModel(),
    getAssistantModel(),
    "OpenRouter",
    [],
    [],
    [],
    null,
    null,
    "not_found"
  );
  return buildAssistantHistoryConversation(context);
}

function useRepositories(): Repositories | null {
  const [repositories, setRepositories] = useState<Repositories | null>(null);

  useEffect(() => {
    let cancelled = false;
    let timer: number | null = null;

    const sync = () => {
      try {
        const next = getRepositories();
        if (!cancelled) setRepositories(next);
        return true;
      } catch {
        return false;
      }
    };

    if (!sync()) {
      timer = window.setInterval(() => {
        if (sync() && timer !== null) {
          window.clearInterval(timer);
        }
      }, 100);
    }

    return () => {
      cancelled = true;
      if (timer !== null) window.clearInterval(timer);
    };
  }, []);

  return repositories;
}
