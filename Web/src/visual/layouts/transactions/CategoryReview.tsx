import { ArrowLeft } from "lucide-react";
import { Button } from "@components/ui/button";
import { Card } from "@components/ui/card";
import { DescriptionField } from "@components/ui/description-field";
import { Progress } from "@components/ui/progress";
import { SelectList, SelectListOption } from "@components/ui/select-list";
import { Skeleton } from "@components/ui/skeleton";
import { cn } from "@lib/utils";

export default function CategoryReview({ model }: { model: CategoryReviewViewModel }) {
  const {
    navigate, status, item, progress, summary, categories, selectedCategoryId, isSuggested, isSaving, hasSaveError,
    selectCategory, confirm, skip, retry, isPartial,
  } = model;
  const backToTimeline = () => navigate(new ToTimelineRoute());

  return (
    <div className="min-h-screen bg-background pb-32">
      <header className="sticky top-0 z-40 border-b bg-background/95 backdrop-blur-[2px] supports-[backdrop-filter]:bg-background/80">
        <div className="flex h-14 items-center gap-4 px-4">
          <Button variant="ghost" size="icon" aria-label={Lang.categoryReview.backToTimeline} onClick={backToTimeline}>
            <ArrowLeft className="h-5 w-5" />
          </Button>
          <h1 className="text-lg font-semibold">{Lang.categoryReview.title}</h1>
        </div>
      </header>

      <main className="mx-auto max-w-2xl space-y-6 p-4">
        {status === "loading" && (
          <div className="space-y-4" role="status" aria-label={Lang.commons.loading}>
            <Skeleton className="h-28 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        )}

        {isPartial && status !== "loading" && status !== "error" && (
          <p className="text-sm text-muted-foreground" role="status">{Lang.categoryReview.partial}</p>
        )}

        {status === "error" && (
          <Message title={Lang.categoryReview.loadError}>
            <Button onClick={retry}>{Lang.categoryReview.tryAgain}</Button>
          </Message>
        )}

        {(status === "empty" || status === "finished") && (
          <Message
            title={status === "empty" ? Lang.categoryReview.empty : Lang.categoryReview.finished}
            text={status === "finished" ? Lang.categoryReview.summary(summary.categorized, summary.skipped) : undefined}
          >
            <Button onClick={backToTimeline}>{Lang.categoryReview.backToTimeline}</Button>
          </Message>
        )}

        {status === "reviewing" && item && (
          <>
            <div className="space-y-2">
              <p className="text-sm text-muted-foreground">{Lang.categoryReview.progress(progress.current, progress.total)}</p>
              <Progress className="h-1.5" aria-hidden value={((progress.current - 1) / progress.total) * 100} />
            </div>

            <Card className="space-y-1 border border-border/50 bg-gradient-card p-5" aria-live="polite">
              <h2 className="break-words text-lg font-semibold">{item.description}</h2>
              <p className={cn("text-xl font-bold", item.amount < 0 ? "text-destructive" : "text-success")}>{formatCurrency(item.amount)}</p>
              <p className="text-sm text-muted-foreground">
                {[item.date?.toLocaleDateString(CurrentLangInfo.short) ?? Lang.categoryReview.undated, item.source].filter(Boolean).join(" • ")}
              </p>
              {item.installments > 1 && (
                <p className="text-sm text-muted-foreground">{Lang.categoryReview.installments(item.installments)}</p>
              )}
            </Card>

            <DescriptionField
              label={Lang.registry.category}
              description={isSuggested ? Lang.categoryReview.suggestedHint : selectedCategoryId ? undefined : Lang.categoryReview.noSuggestionHint}
            >
              <SelectList
                aria-label={Lang.registry.category}
                options={categories}
                value={selectedCategoryId}
                onChange={(categoryId) => selectCategory(categoryId as string)}
                placeholder={Lang.timeline.selectCategoriesPlaceholder}
              />
            </DescriptionField>
            {hasSaveError && <p role="alert" className="text-sm text-destructive">{Lang.categoryReview.saveError}</p>}
          </>
        )}
      </main>

      {status === "reviewing" && (
        <div className="fixed bottom-0 left-0 right-0 z-30 border-t bg-background/95 backdrop-blur-[2px] supports-[backdrop-filter]:bg-background/80 p-4">
          <div className="mx-auto flex max-w-2xl gap-3">
            <Button variant="outline" className="flex-1" disabled={isSaving} onClick={skip}>{Lang.categoryReview.skip}</Button>
            <Button className="flex-1" disabled={isSaving || !selectedCategoryId} onClick={confirm}>{Lang.commons.confirm}</Button>
          </div>
        </div>
      )}
    </div>
  );
}

function Message({ title, text, children }: { title: string; text?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-4 py-12 text-center" role="status">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold">{title}</h2>
        {text && <p className="text-sm text-muted-foreground">{text}</p>}
      </div>
      {children}
    </div>
  );
}

function formatCurrency(value: number) {
  return new Intl.NumberFormat(CurrentLangInfo.short, { style: "currency", currency: "BRL" }).format(value);
}

export interface CategoryReviewItem {
  description: string;
  /** Negative is an expense. */
  amount: number;
  date?: Date;
  source: string;
  /** Uncategorized installments of the purchase that the choice applies to; 1 for a single entry. */
  installments: number;
}

export interface CategoryReviewViewModel {
  navigate: (route: CategoryReviewRoute) => void;
  status: "loading" | "error" | "empty" | "reviewing" | "finished";
  /** Only the history on this device was checked. */
  isPartial: boolean;
  item?: CategoryReviewItem;
  progress: { current: number; total: number };
  summary: { categorized: number; skipped: number };
  categories: SelectListOption[];
  /** The choice of the user or, before it, the suggestion. */
  selectedCategoryId: string;
  isSuggested: boolean;
  isSaving: boolean;
  hasSaveError: boolean;
  selectCategory: (categoryId: string) => void;
  confirm: () => void;
  skip: () => void;
  retry: () => void;
}

// Navigation Routes
export class CategoryReviewRoute {}

export class ToTimelineRoute extends CategoryReviewRoute {}
