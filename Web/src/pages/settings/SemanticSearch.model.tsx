import { useEffect, useState, useSyncExternalStore } from "react";

import { EMBEDDING_MODEL } from "@features/semantic-search/models/embeddingModel";
import { isModelDownloaded } from "@features/semantic-search/services/modelCache";
import { canRunModel } from "@features/semantic-search/services/webGpu";
import type { SemanticSearchSettingsViewModel } from "@layouts/settings/SemanticSearchSettings";
import type { SemanticSearchSessionState } from "../../data/service/SemanticSearchService";
import { getServices } from "@services";

type Phase = SemanticSearchSettingsViewModel["phase"];

function phaseOf(isCompatible: boolean | null, isAccepted: boolean, state: SemanticSearchSessionState | null): Phase {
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
  const search = getServices().semanticSearch;
  const state = useSyncExternalStore(search.subscribe, search.getState);
  const isAccepted = useSyncExternalStore(search.subscribe, search.isAccepted);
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
    onAccept: () => void search.accept(),
    onPause: () => search.setPaused(true),
    onResume: () => search.setPaused(false),
    onRemove: () => void search.remove().then(() => setDownloaded(false)),
  };
}
