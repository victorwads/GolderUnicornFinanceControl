import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";

import type { Repositories } from "@repositories";
import getRepositories from "@repositories";
import { useAssistantContext } from "@features/assistant/AssistantContext";
import { useAiCall } from "@features/assistant/hooks/useAiCall";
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
  const { context, status } = useAiCall(repositories, conversationId);
  const isDeveloperMode = isDeveloperOptionsEnabled();
  // The instance may be the same after a change, so it is built again on every render
  const conversation = context && buildAssistantHistoryConversation(context);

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
    conversation,
    status,
    isDeveloperMode,
    canResumeConversation: conversation ? !conversation.finishReason.startsWith("finished_by_assistant") : false,
    onResumeConversation: () => {
      if (!conversation) return;
      openWithConversation(conversation);
      router("/");
    },
  };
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
