import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";

import { AiCallContext, type AiModel } from "@models";
import type { Repositories } from "@repositories";
import getRepositories from "@repositories";
import { getAssistantModel, setAssistantModel } from "@features/assistant/AssistantController";
import { MONTHLY_AI_COST_LIMIT_BRL } from "@features/assistant/costControl";
import { useAiCallHistory } from "@features/assistant/hooks/useAiCallHistory";
import { isDeveloperOptionsEnabled } from "@pages/settings/developerOptions";
import {
  AssistantHistoryListViewModel,
  AssistantHistoryRoute,
  ToConversationRoute,
  ToMoreRoute,
} from "@layouts/assistant/AssistantHistoryList";
import { buildAssistantHistoryConversations } from "./assistantHistoryAdapter";

export function useAssistantHistoryModel(): AssistantHistoryListViewModel {
  const router = useNavigate();
  const { conversationId } = useParams<{ conversationId?: string }>();
  const repositories = useRepositories();
  const { calls, hasMore, isLoadingMore, loadMore, monthlyCostBRL } = useAiCallHistory(repositories);
  const isDeveloperMode = isDeveloperOptionsEnabled();

  const conversations = useMemo(() => buildAssistantHistoryConversations(calls), [calls]);

  function navigate(route: AssistantHistoryRoute) {
    switch (true) {
      case route instanceof ToMoreRoute:
        router("/settings");
        break;
      case route instanceof ToConversationRoute:
        router(`/assistant/${route.conversationId}`);
        break;
      default:
        console.warn("Unknown route type", route);
        break;
    }
  }

  return {
    navigate,
    conversations,
    hasMoreConversations: hasMore,
    isLoadingMore,
    onLoadMore: () => void loadMore(),
    selectedConversationId: conversationId,
    monthlyUsage: {
      currentCostBRL: monthlyCostBRL,
      limitBRL: MONTHLY_AI_COST_LIMIT_BRL,
      progressPercent: Math.min((monthlyCostBRL / MONTHLY_AI_COST_LIMIT_BRL) * 100, 100),
      exceededAmountBRL:
        monthlyCostBRL > MONTHLY_AI_COST_LIMIT_BRL
          ? Number((monthlyCostBRL - MONTHLY_AI_COST_LIMIT_BRL).toFixed(2))
          : null,
    },
    isDeveloperMode,
    modelOptions: AiCallContext.PriceModels,
    selectedModel: getAssistantModel(),
    onModelChange: (model) => {
      if (!isDeveloperMode) return;
      setAssistantModel(model as AiModel);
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
