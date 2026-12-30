import { ShieldCheck } from "lucide-react";
import { Card } from "@components/ui/card";
import { Progress } from "@components/ui/progress";
import { cn } from "@lib/utils";

export interface EncryptionProgressInfo {
  /** Name of the group of records, already translated. */
  label: string;
  /** Groups already finished. */
  current: number;
  max: number;
  sub?: { max: number; current: number };
}

type EncryptionProgressProps = {
  progress?: EncryptionProgressInfo | null;
  /** Covers the screen while the person has nothing else to do. Otherwise it stays in the corner. */
  blocking?: boolean;
};

export function EncryptionProgress({ progress, blocking = false }: EncryptionProgressProps) {
  if (!progress) return null;

  const LocalLang = Lang.auth.encryptionProgress;
  const { label, current, max, sub } = progress;
  const inGroup = sub?.max ? sub.current / sub.max : 0;
  const percentage = max > 0 ? Math.min(100, Math.round(((current + inGroup) / max) * 100)) : 0;

  return (
    <div className={blocking
      ? "fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-4 backdrop-blur-sm"
      : "pointer-events-none fixed inset-x-4 bottom-24 z-50 flex justify-end"}
    >
      <Card
        role="status"
        className={cn("w-full animate-fade-in space-y-5 border-border/50 shadow-lg", blocking ? "max-w-md p-6" : "max-w-sm p-4")}
      >
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-primary/10">
            <ShieldCheck className="h-6 w-6 animate-pulse text-primary" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h3 className="font-semibold text-foreground">{LocalLang.title}</h3>
            <p className="text-sm text-muted-foreground">{blocking ? LocalLang.keepOpen : LocalLang.background}</p>
          </div>
        </div>

        <div className="space-y-2">
          <Progress value={percentage} className="h-2" aria-label={LocalLang.title} />
          <div className="flex items-center justify-between gap-3 text-sm">
            <span className="truncate text-muted-foreground">
              {sub?.max ? LocalLang.records(label, sub.current, sub.max) : label}
            </span>
            <span className="shrink-0 font-medium tabular-nums text-foreground">{percentage}%</span>
          </div>
        </div>
      </Card>
    </div>
  );
}
