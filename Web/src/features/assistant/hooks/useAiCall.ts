import { useEffect, useState } from "react";
import type { AiCallContext } from "@models";
import type { Repositories } from "@repositories";
import { createLogger } from "@utils/logger";

const logger = createLogger("assistant");

type Missing = "loading" | "notFound" | "unavailable";

/** One conversation of the history, which may not be in memory, and why it cannot be shown. */
export function useAiCall(repositories: Repositories | null, id: string | undefined) {
  const [state, setState] = useState<{ id?: string; context?: AiCallContext; missing: Missing }>({ missing: "loading" });

  useEffect(() => {
    if (!repositories || !id) return;

    let cancelled = false;
    let missing: Missing = "loading";
    const publish = () => {
      const local = repositories.aiCalls.getLocalById(id);
      // Conversations of the first format cannot be shown
      const context = local && !local._deletedAt && local.version === 2 ? local : undefined;
      if (!cancelled) setState({ id, context, missing });
    };
    const load = () => repositories.aiCalls.loadById(id)
      .then((found) => { missing = found === null ? "unavailable" : "notFound"; })
      .catch((error) => {
        logger.warn("loadConversation:error", { error });
        missing = "unavailable";
      })
      .then(publish);

    publish();
    void load();
    window.addEventListener("online", load);
    const unsubscribe = repositories.aiCalls.addUpdatedEventListenner(publish);
    return () => {
      cancelled = true;
      window.removeEventListener("online", load);
      unsubscribe();
    };
  }, [repositories, id]);

  const current = state.id === id ? state : { context: undefined, missing: "loading" as const };
  return { context: current.context, status: current.context ? "ready" as const : current.missing };
}
