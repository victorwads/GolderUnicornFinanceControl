import { Skeleton } from "@components/ui/skeleton";
import { cn } from "@lib/utils";

/** Outdated: the last value known, before changes this device cannot sum. Unavailable: none is known. */
export type BalanceStatus = "loading" | "current" | "outdated" | "unavailable";

interface BalanceValueProps {
  value: number | null | undefined;
  status: BalanceStatus;
  className?: string;
  skeletonClassName?: string;
  noteClassName?: string;
}

/** The only way to show an account balance: a value that is not current always says so. */
export function BalanceValue({ value, status, className, skeletonClassName, noteClassName }: BalanceValueProps) {
  const note = cn("block text-xs font-normal text-muted-foreground", noteClassName);
  if (status === "unavailable") return <span role="status" className={note}>{Lang.timeline.balanceUnavailable}</span>;
  if (status === "loading" || value === null || value === undefined) return <Skeleton className={skeletonClassName} />;
  return (
    <span className={cn("block", className)}>
      {value.toLocaleString(CurrentLangInfo.short, { style: "currency", currency: "BRL", minimumFractionDigits: 2 })}
      {status === "outdated" && <span role="status" className={note}>{Lang.timeline.balanceOutdated}</span>}
    </span>
  );
}
