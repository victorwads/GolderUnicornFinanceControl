import { Loader2 } from "lucide-react";

/** Always takes the same space, so that what is around it does not move. */
export function LoadingIndicator({ isLoading, label }: { isLoading: boolean; label: string }) {
  return (
    <span role="status" aria-live="polite" className="inline-flex h-4 w-4 shrink-0 items-center justify-center">
      {isLoading && (
        <>
          <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin text-muted-foreground motion-reduce:animate-none" />
          <span className="sr-only">{label}</span>
        </>
      )}
    </span>
  );
}
