import { useCallback, useEffect, useState } from "react";
import type { AiCallContext } from "@models";
import type { Repositories } from "@repositories";
import { createLogger } from "@utils/logger";

import { getCurrentMonthAiCostBRL } from "../costControl";

const logger = createLogger("assistant");

/** The conversations of the history, read in pages, and what was spent with the assistant this month. */
export function useAiCallHistory(repositories: Repositories | null) {
  const [calls, setCalls] = useState<AiCallContext[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [monthlyCostBRL, setMonthlyCostBRL] = useState(0);

  const publish = useCallback(() => {
    if (!repositories) return;
    const history = repositories.aiCalls.getHistory();
    setCalls(history.items);
    setHasMore(history.hasMore);
    getCurrentMonthAiCostBRL(repositories)
      .then((cost) => setMonthlyCostBRL(Number(cost.toFixed(2))))
      .catch((error) => logger.warn("monthlyCost:error", { error }));
  }, [repositories]);

  const load = useCallback(async (more: boolean) => {
    if (!repositories) return;
    try {
      await repositories.aiCalls.loadHistory({ more });
    } catch (error) {
      logger.warn("loadHistory:error", { error });
    }
    publish();
  }, [repositories, publish]);

  useEffect(() => {
    if (!repositories) return;
    publish();
    void load(false);
    return repositories.aiCalls.addUpdatedEventListenner(publish);
  }, [repositories, publish, load]);

  const loadMore = useCallback(async () => {
    setIsLoadingMore(true);
    await load(true);
    setIsLoadingMore(false);
  }, [load]);

  return { calls, hasMore, isLoadingMore, loadMore, monthlyCostBRL };
}
