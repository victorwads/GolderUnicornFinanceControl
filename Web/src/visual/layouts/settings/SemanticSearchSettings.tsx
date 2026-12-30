import { Button } from "@components/ui/button";
import { Card } from "@components/ui/card";
import { Progress } from "@components/ui/progress";

interface SemanticSearchSettingsProps {
  model: SemanticSearchSettingsViewModel;
}

/** Consent, progress and removal of the search by meaning that runs on this device. */
export default function SemanticSearchSettings({ model }: SemanticSearchSettingsProps) {
  const LocalLang = Lang.settings.semanticSearch;
  const { phase, megabytes, indexed, total } = model;

  const status = {
    checking: null,
    incompatible: LocalLang.incompatible,
    off: model.isDownloaded ? LocalLang.alreadyDownloaded : LocalLang.offer(megabytes),
    idle: LocalLang.idle,
    loading: LocalLang.loading(model.downloadPercent),
    reading: LocalLang.reading,
    indexing: LocalLang.indexing(indexed, total),
    paused: LocalLang.paused(indexed, total),
    ready: LocalLang.ready(total),
    failed: LocalLang.failed,
    "gpu-lost": LocalLang.gpuLost,
  }[phase];
  const isIndexing = phase === "indexing" || phase === "paused";
  const progress = isIndexing ? (100 * indexed) / total : model.downloadPercent;

  const remove = () => {
    if (window.confirm(LocalLang.removeConfirm)) model.onRemove();
  };

  return (
    <Card className="p-4 space-y-3 border-border/50">
      <div>
        <p className="text-sm font-medium text-foreground">{LocalLang.title}</p>
        <p className="text-xs text-muted-foreground">{LocalLang.description}</p>
      </div>
      {phase !== "incompatible" && <p className="text-xs text-muted-foreground">{LocalLang.unencrypted}</p>}
      {status && <p className="text-sm text-foreground" role="status">{status}</p>}
      {(isIndexing || phase === "loading") && <Progress className="h-2" value={progress} />}
      {model.isPartial && <p className="text-xs text-muted-foreground">{LocalLang.partial}</p>}
      {phase === "off" && (
        <p className="text-xs text-muted-foreground">
          {LocalLang.terms}{" "}
          <a className="underline" href={model.termsUrl} target="_blank" rel="noreferrer">{model.termsName}</a>
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {phase === "off" && (
          <Button size="sm" onClick={model.onAccept}>
            {model.isDownloaded ? LocalLang.turnOn : LocalLang.accept(megabytes)}
          </Button>
        )}
        {phase === "failed" && <Button size="sm" onClick={model.onAccept}>{LocalLang.retry}</Button>}
        {phase === "indexing" && <Button size="sm" variant="outline" onClick={model.onPause}>{LocalLang.pause}</Button>}
        {phase === "paused" && <Button size="sm" variant="outline" onClick={model.onResume}>{LocalLang.resume}</Button>}
        {model.canRemove && <Button size="sm" variant="ghost" onClick={remove}>{LocalLang.remove}</Button>}
      </div>
    </Card>
  );
}

export interface SemanticSearchSettingsViewModel {
  /** 'incompatible': the device cannot run the model, so nothing is offered. */
  phase: "checking" | "incompatible" | "off" | "idle" | "loading" | "reading" | "indexing" | "paused" | "ready" | "failed" | "gpu-lost";
  megabytes: number;
  termsName: string;
  termsUrl: string;
  isDownloaded: boolean;
  downloadPercent: number;
  indexed: number;
  total: number;
  /** Part of the history is not on this device. */
  isPartial: boolean;
  /** There is something of this feature on the device. */
  canRemove: boolean;
  /** Starts the download, so it is only called from the button that shows the size and the terms. */
  onAccept: () => void;
  onPause: () => void;
  onResume: () => void;
  onRemove: () => void;
}
