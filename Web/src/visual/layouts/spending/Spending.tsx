import { useState } from "react";
import { ArrowLeft, ChevronDown, ChevronRight } from "lucide-react";

import Icon, { getIconByCaseInsensitiveName } from "@components/Icons";
import { MissingValue } from "@components/CollectionStatus";
import { TimelineMonthNavigator } from "@components/TimelineMonthNavigator";
import { Button } from "@components/ui/button";
import { Card } from "@components/ui/card";
import { Skeleton } from "@components/ui/skeleton";
import { cn } from "@lib/utils";

export default function Spending({ model }: { model: SpendingViewModel }) {
  const { navigate, view, setView, periodLabel, periodRange, previous, next, status, summary, items } = model;
  const texts = Lang.spending;

  return (
    <div className="mx-auto min-h-screen max-w-3xl bg-background pb-24">
      <header className="sticky top-0 z-10 space-y-3 border-b border-border bg-background/95 p-4 backdrop-blur-[2px]">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="icon" aria-label={texts.back} onClick={() => navigate(new ToMoreRoute())}>
            <ArrowLeft className="h-5 w-5" />
          </Button>
          <h1 className="text-lg font-bold text-foreground">{texts.title}</h1>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex gap-1" role="group" aria-label={texts.viewLabel}>
            {(["month", "year"] as const).map((option) => (
              <Button key={option} size="sm" variant={view === option ? "default" : "outline"} aria-pressed={view === option} onClick={() => setView(option)}>
                {option === "month" ? texts.month : texts.year}
              </Button>
            ))}
          </div>
          <TimelineMonthNavigator monthLabel={periodLabel} monthRange={periodRange} onPrevious={previous} onNext={next} />
        </div>
      </header>

      <main className="space-y-4 p-4" aria-busy={status === "loading"}>
        {status === "loading" && (
          <div className="space-y-3" role="status" aria-label={Lang.commons.loading}>
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        )}

        {status === "askYear" && (
          <Card className="space-y-3 p-5 text-center">
            <p className="text-sm text-muted-foreground">{texts.yearHint}</p>
            <Button onClick={model.calculateYear}>{texts.calculateYear}</Button>
          </Card>
        )}

        {status === "error" && (
          <div className="space-y-3 py-8 text-center" role="alert">
            <p>{model.isOffline ? texts.offline : texts.error}</p>
            <Button onClick={model.retry}>{texts.retry}</Button>
          </div>
        )}

        {status === "ready" && summary && (
          <>
            {model.isIncomplete && (
              <div className="space-y-2 rounded-lg border border-border bg-muted/50 p-4 text-sm" role="status">
                <p>{model.isOffline ? texts.incompleteOffline : texts.incomplete}</p>
                <Button size="sm" variant="outline" onClick={model.retry}>{texts.retry}</Button>
              </div>
            )}

            <Card className="space-y-3 p-5">
              <div>
                <p className="text-xs text-muted-foreground">{texts.total}</p>
                {model.areTotalsMissing ? <MissingValue /> : <p className="text-3xl font-bold text-foreground">{formatCurrency(summary.spent)}</p>}
              </div>
              {!model.areTotalsMissing && <dl className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
                <Amount label={texts.income} value={summary.income} />
                {summary.unpaidExpense > 0 && <Amount label={texts.unpaidExpense} value={summary.unpaidExpense} />}
                {summary.unpaidIncome > 0 && <Amount label={texts.unpaidIncome} value={summary.unpaidIncome} />}
              </dl>}
            </Card>

            {items.length === 0 ? (
              !model.isIncomplete && <p className="py-8 text-center text-muted-foreground">{texts.empty}</p>
            ) : (
              <>
                <ul className="space-y-2">
                  {items.map((item) => <CategoryRow key={item.id} item={item} navigate={navigate} />)}
                </ul>
                <p className="text-xs text-muted-foreground">{texts.timelineNote}</p>
              </>
            )}
          </>
        )}
      </main>
    </div>
  );
}

function Amount({ label, value }: { label: string; value: number }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-semibold text-foreground">{formatCurrency(value)}</dd>
    </div>
  );
}

/** The bar repeats the percentage written beside it, so nothing is told by color or size alone. */
function CategoryRow({ item, navigate, parentName }: { item: SpendingItem; navigate: SpendingViewModel["navigate"]; parentName?: string }) {
  const [isOpen, setIsOpen] = useState(false);
  const texts = Lang.spending;
  const share = item.percent === undefined ? texts.refunded : `${item.percent}%`;

  return (
    <li>
      <Card className={cn("overflow-hidden", parentName && "border-dashed")}>
        <div className="flex items-stretch">
          <button
            type="button"
            className="min-w-0 flex-1 space-y-2 p-3 text-left hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={texts.openCategory(item.name, formatCurrency(item.value), share)}
            onClick={() => navigate(new ToCategoryRoute(item))}
          >
            <span className="flex items-center gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full" style={{ backgroundColor: `${item.color}20` }}>
                <Icon icon={getIconByCaseInsensitiveName(item.iconName)} className="h-4 w-4" style={{ color: item.color }} />
              </span>
              <span className="min-w-0 flex-1 break-words text-sm font-medium text-foreground">{item.name}</span>
              <span className="shrink-0 text-right">
                <span className="block text-sm font-semibold text-foreground">{formatCurrency(item.value)}</span>
                <span className="block text-xs text-muted-foreground">{share}</span>
              </span>
            </span>
            <span className="block h-2 overflow-hidden rounded-full bg-muted" aria-hidden>
              <span className="block h-full rounded-full" style={{ width: `${item.percent ?? 0}%`, backgroundColor: item.color }} />
            </span>
          </button>
          {item.children.length > 0 && (
            <Button
              variant="ghost"
              className="h-auto rounded-none px-3"
              aria-expanded={isOpen}
              aria-label={(isOpen ? Lang.categoryTree.collapse : Lang.categoryTree.expand)(item.name)}
              onClick={() => setIsOpen(!isOpen)}
            >
              {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
            </Button>
          )}
        </div>
      </Card>
      {isOpen && (
        <ul className="mt-2 space-y-2 pl-6">
          {item.children.map((child) => <CategoryRow key={`${child.id}-${child.name}`} item={child} navigate={navigate} parentName={item.name} />)}
        </ul>
      )}
    </li>
  );
}

function formatCurrency(value: number) {
  return new Intl.NumberFormat(CurrentLangInfo.short, { style: "currency", currency: "BRL" }).format(value);
}

export interface SpendingItem {
  id: string;
  kind: "category" | "uncategorized" | "deleted" | "direct";
  name: string;
  iconName: string;
  color: string;
  value: number;
  /** Absent when refunds were larger than the purchases. */
  percent?: number;
  categoryIds: string[];
  children: SpendingItem[];
}

export interface SpendingSummary {
  spent: number;
  income: number;
  unpaidExpense: number;
  unpaidIncome: number;
}

export interface SpendingViewModel {
  navigate: (route: SpendingRoute) => void;
  view: "month" | "year";
  setView: (view: "month" | "year") => void;
  periodLabel: string;
  periodRange: string;
  previous: () => void;
  next: () => void;
  /** "askYear": the year is only read after the person asks. */
  status: "loading" | "askYear" | "ready" | "error";
  summary?: SpendingSummary;
  items: SpendingItem[];
  isOffline: boolean;
  /** Part of the period could not be read, so the totals may be low. */
  isIncomplete: boolean;
  /** Entries of the period are not on this device, so the totals cannot be shown. */
  areTotalsMissing: boolean;
  calculateYear: () => void;
  retry: () => void;
}

// Navigation Routes
export class SpendingRoute {}
export class ToMoreRoute extends SpendingRoute {}
export class ToCategoryRoute extends SpendingRoute {
  constructor(public item: SpendingItem) { super() }
}
