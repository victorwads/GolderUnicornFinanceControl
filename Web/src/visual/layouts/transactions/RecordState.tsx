import { ArrowLeft } from "lucide-react";
import { Button } from "@components/ui/button";
import { Skeleton } from "@components/ui/skeleton";

/** Shown by an edit screen instead of the form, while the record is not there to be edited. */
export default function RecordState({ title, opening, onBack }: { title: string; opening: Opening; onBack: () => void }) {
  const { state, retry } = opening;

  return (
    <div className="min-h-screen bg-background">
      <header className="sticky top-0 z-40 border-b bg-background/95 backdrop-blur-[2px] supports-[backdrop-filter]:bg-background/80">
        <div className="flex h-14 items-center gap-4 px-4">
          <Button variant="ghost" size="icon" aria-label={Lang.recordOpening.back} onClick={onBack}>
            <ArrowLeft className="h-5 w-5" />
          </Button>
          <h1 className="text-lg font-semibold">{title}</h1>
        </div>
      </header>

      {state === "loading" ? (
        <div className="space-y-4 p-4" role="status" aria-label={Lang.commons.loading}>
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : (
        <div className="space-y-4 px-4 py-12 text-center" role="status">
          <p>{Lang.recordOpening[state]}</p>
          {state !== "missing" && <Button onClick={retry}>{Lang.recordOpening.retry}</Button>}
        </div>
      )}
    </div>
  );
}

/** "offline": it is not on this device and there is no connection, so it may exist. */
export type OpeningState = "loading" | "offline" | "missing" | "error";

export interface Opening {
  state: OpeningState;
  retry: () => void;
}
