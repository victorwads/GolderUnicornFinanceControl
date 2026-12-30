import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";

import { AssistantHistoryConversation, AssistantTimelineEntry } from "@pages/assistant/assistantHistory.types";
import { buildTimelineEntries } from "@pages/assistant/assistantHistoryAdapter";
import AssistantOnboardingPrompt from "./AssistantOnboarding.prompt";
import AssistantController, { hasPendingAiContext } from "./AssistantController";

type AssistantContextValue = {
  conversationId: string | null;
  history: AssistantTimelineEntry[];
  processing: boolean;
  isFinished: boolean;
  isOnboardingMode: boolean;
  isOpen: boolean;
  setIsOpen: (value: boolean) => void;
  sendUserAnswer: (answer: string) => void;
  openWithConversation: (conversation: AssistantHistoryConversation) => void;
  startNewConversation: () => void;
};

const AssistantContext = createContext<AssistantContextValue | undefined>(undefined);

export function AssistantProvider({ children }: { children: ReactNode }) {
  const [processing, setProcessing] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [history, setHistory] = useState<AssistantTimelineEntry[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [isFinished, setIsFinished] = useState(false);
  const [isOnboardingMode, setIsOnboardingMode] = useState(false);
  const [confirmation, setConfirmation] = useState<string | null>(null);
  /** Answers the question of the conversation on screen. Cleared whenever the conversation changes. */
  const answerQuestion = useRef<((answer: string) => void) | null>(null);
  const currentRun = useRef(0);
  const navigate = useNavigate();

  const controller = useMemo(() => 
    new AssistantController(
      (message, kind) => new Promise<string>((resolve) => {
        answerQuestion.current = resolve;
        // The history only has questions asked by the model, not the ones made by the app
        setConfirmation(kind === "confirm" ? message : null);
        setProcessing(false);
      }),
      (_, context) => {
        setHistory(buildTimelineEntries(context));
      },
      (route: string, queryParams?: Record<string, string>) => {
        const url = new URL(route, window.location.origin);
        Object.entries(queryParams || {}).forEach(([key, value]) => {
          url.searchParams.set(key, value);
        });

        navigate({
          pathname: url.pathname, search: url.search
        });
      },
      (context) => {
        setConversationId(context.id);
        setHistory(buildTimelineEntries(context));
        setIsFinished(Boolean(context.finishReason?.startsWith("finished_by_assistant")));
      },
      (onboarding) => {
        setIsOnboardingMode(onboarding);
      },
    ),
    []
  );

  useEffect(() => () => controller.cancelSession(), [controller]);

  const visibleHistory = useMemo<AssistantTimelineEntry[]>(() => confirmation === null ? history : [...history, {
    id: "pending-confirmation",
    type: "assistant",
    timestamp: new Date().toLocaleTimeString(CurrentLangInfo.short),
    content: confirmation,
  }], [history, confirmation]);

  const leaveConversation = () => {
    currentRun.current += 1;
    answerQuestion.current = null;
    setConfirmation(null);
    setProcessing(false);
  };

  return <AssistantContext.Provider value={{
    conversationId,
    history: visibleHistory,
    processing,
    isFinished,
    isOnboardingMode,
    isOpen,
    setIsOpen,
    sendUserAnswer: (answer: string) => {
      if (isFinished) {
        return;
      }
      const resolveQuestion = answerQuestion.current;
      if (hasPendingAiContext()) leaveConversation();
      setProcessing(true);
      if (resolveQuestion && !hasPendingAiContext()) {
        answerQuestion.current = null;
        setConfirmation(null);
        resolveQuestion(answer);
        return;
      }

      const run = ++currentRun.current;
      controller
        .run(answer, CurrentLangInfo.short)
        .catch((error) => console.error("Assistant run failed", error))
        .finally(() => {
          if (currentRun.current === run) setProcessing(false);
        });
    },
    openWithConversation: (conversation) => {
      leaveConversation();
      setConversationId(conversation.id);
      controller.openConversation(conversation.context);
      setHistory(conversation.entries);
      setIsFinished(Boolean(conversation.finishReason?.startsWith("finished_by_assistant")));
      setIsOnboardingMode(isOnboardingConversation(conversation));
      setIsOpen(true);
    },
    startNewConversation: () => {
      leaveConversation();
      controller.startNewConversation();
      setConversationId(null);
      setHistory([]);
      setIsFinished(false);
      setIsOpen(true);
    },
  }}>{children}</AssistantContext.Provider>;
}

export function useAssistantContext() {
  const context = useContext(AssistantContext);
  if (!context) {
    throw new Error("useAssistantContext must be used within AssistantProvider");
  }

  return context;
}

function isOnboardingConversation(conversation: AssistantHistoryConversation): boolean {
  const firstEntry = conversation.context?.history?.[0];
  return firstEntry?.role === "system" && firstEntry.content === AssistantOnboardingPrompt;
}
