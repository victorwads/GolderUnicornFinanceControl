import { useEffect, useState, useSyncExternalStore } from "react";

import { EMBEDDING_MODEL } from "@features/semantic-search/models/embeddingModel";
import { isModelDownloaded } from "@features/semantic-search/services/modelCache";
import {
  acceptSemanticSearch,
  getSemanticSearchState,
  isSemanticSearchAccepted,
  removeSemanticSearch,
  setIndexingPaused,
  subscribeToSemanticSearch,
} from "@features/semantic-search/services/semanticSearchSession";
import { canRunModel } from "@features/semantic-search/services/webGpu";
import type { SemanticSearchSettingsViewModel } from "@layouts/settings/SemanticSearchSettings";

type Phase = SemanticSearchSettingsViewModel["phase"];

function phaseOf(isCompatible: boolean | null, isAccepted: boolean, state: ReturnType<typeof getSemanticSearchState>): Phase {
  if (isCompatible === null) return "checking";
  if (!isCompatible) return "incompatible";
  if (!isAccepted) return "off";
  if (!state || state.model.state === "idle") return "idle";
  if (state.model.state === "failed") return state.model.reason === "gpu-lost" ? "gpu-lost" : "failed";
  if (state.model.state === "loading") return "loading";
  if (state.indexed === state.total) return state.isReading ? "reading" : "ready";
  return state.paused ? "paused" : "indexing";
}

export function useSemanticSearchModel(): SemanticSearchSettingsViewModel {
  const state = useSyncExternalStore(subscribeToSemanticSearch, getSemanticSearchState);
  const isAccepted = useSyncExternalStore(subscribeToSemanticSearch, isSemanticSearchAccepted);
  const [isCompatible, setCompatible] = useState<boolean | null>(null);
  const [isDownloaded, setDownloaded] = useState(false);

  useEffect(() => {
    let isCurrent = true;
    void Promise.all([canRunModel(), isModelDownloaded()]).then(([compatible, downloaded]) => {
      if (!isCurrent) return;
      setCompatible(compatible);
      setDownloaded(downloaded);
    });
    return () => { isCurrent = false; };
  }, [isAccepted]);

  const model = state?.model;

  return {
    phase: phaseOf(isCompatible, isAccepted, state),
    megabytes: Math.round(EMBEDDING_MODEL.downloadBytes / 1e6),
    termsName: EMBEDDING_MODEL.termsName,
    termsUrl: EMBEDDING_MODEL.termsUrl,
    isDownloaded,
    downloadPercent: model?.state === "loading" ? Math.min(100, Math.floor((100 * model.loadedBytes) / model.totalBytes)) : 0,
    indexed: state?.indexed ?? 0,
    total: state?.total ?? 0,
    isPartial: state?.isPartial ?? false,
    canRemove: isAccepted || isDownloaded,
    onAccept: () => void acceptSemanticSearch(),
    onPause: () => setIndexingPaused(true),
    onResume: () => setIndexingPaused(false),
    onRemove: () => void removeSemanticSearch().then(() => setDownloaded(false)),
  };
}
