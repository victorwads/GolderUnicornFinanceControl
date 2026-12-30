import { useCallback, useState } from "react";

import type { Opening, OpeningState } from "@layouts/transactions/RecordState";

/**
 * State of the record an edit form is opening; `opening` is undefined once it is on screen, and
 * on a form that creates. `attempt` changes when the person asks to try again.
 */
export function useOpening(id: string | undefined) {
  const [state, setState] = useState<OpeningState | undefined>(id ? "loading" : undefined);
  const [attempt, setAttempt] = useState(0);

  const fail = useCallback((error: unknown) => {
    console.warn("Could not open the record", error);
    const isOffline = navigator.onLine === false || (error as { code?: string })?.code === "unavailable";
    setState(isOffline ? "offline" : "error");
  }, []);

  const opening: Opening | undefined = state && {
    state,
    retry: () => {
      setState("loading");
      setAttempt((current) => current + 1);
    },
  };

  return { opening, attempt, setState, fail };
}
