import { Button } from "@components/ui/button";

/** What is missing of the history on this device. */
export interface HistoryState {
  status: "complete" | "offline" | "partial" | "failed" | "searching";
  /** Month being read while searching. */
  progress?: string;
}

interface HistoryNoticeProps {
  history: HistoryState;
  onSearch: () => void;
  onCancel?: () => void;
}

export function HistoryNotice({ history: { status, progress }, onSearch, onCancel }: HistoryNoticeProps) {
  if (status === "complete") return null;
  const texts = Lang.timeline;
  const messages = {
    offline: texts.historyOffline,
    partial: texts.historyPartial,
    failed: texts.historyFailed,
    searching: texts.historySearching(progress ?? ""),
  };

  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/60 bg-muted/30 px-4 py-3">
      <p className="text-sm text-muted-foreground">{messages[status]}</p>
      {status === "searching"
        ? onCancel && <Button type="button" variant="ghost" size="sm" onClick={onCancel}>{Lang.commons.cancel}</Button>
        : (
          <Button type="button" variant="outline" size="sm" onClick={onSearch}>
            {status === "partial" ? texts.historySearch : texts.historyRetry}
          </Button>
        )}
    </div>
  );
}
