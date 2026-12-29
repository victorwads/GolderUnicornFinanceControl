import { ArrowLeft, ChevronRight } from "lucide-react";

import { HistoryNotice, HistoryState } from "@components/HistoryNotice";
import { LoadingIndicator } from "@components/LoadingIndicator";
import { Badge } from "@components/ui/badge";
import { Button } from "@components/ui/button";
import { Card } from "@components/ui/card";

export interface UnpaidInvoice {
  id: string;
  cardName: string;
  month: string;
  dueDate: string;
  isOverdue: boolean;
  total: string;
}

export interface UnpaidInvoicesViewModel {
  /** Null until they are known. */
  invoices: UnpaidInvoice[] | null;
  isLoading: boolean;
  history: HistoryState;
  open: (id: string) => void;
  showOlder: () => void;
  retry: () => void;
  goBack: () => void;
}

export default function UnpaidInvoices({ model }: { model: UnpaidInvoicesViewModel }) {
  const { invoices, isLoading, history, open, showOlder, retry, goBack } = model;
  const texts = Lang.invoices;

  return (
    <div className="mx-auto min-h-full max-w-4xl">
      <header className="sticky top-0 z-10 flex items-center gap-3 border-b border-border bg-background/95 p-4 backdrop-blur">
        <Button variant="ghost" size="icon" onClick={goBack} aria-label={texts.back}>
          <ArrowLeft className="h-5 w-5" />
        </Button>
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold text-foreground">{texts.unpaidTitle}</h1>
            <LoadingIndicator isLoading={isLoading} label={Lang.timeline.loadingEntries} />
          </div>
          <p className="text-sm text-muted-foreground">{texts.unpaidHint}</p>
        </div>
      </header>

      <div className="space-y-3 p-4">
        {invoices?.length === 0 && history.status === "complete" && (
          <p className="py-8 text-center text-muted-foreground">{texts.unpaidEmpty}</p>
        )}
        {invoices?.map((invoice) => (
          <button key={invoice.id} type="button" className="block w-full text-left" onClick={() => open(invoice.id)}>
            <Card className="flex items-center gap-4 border-border/50 p-4 transition-colors hover:bg-accent/50">
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold text-foreground">{invoice.cardName} • {invoice.month}</p>
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  {texts.dueOn}: {invoice.dueDate}
                  {invoice.isOverdue && <Badge variant="destructive">{texts.overdue}</Badge>}
                </div>
              </div>
              <p className="font-bold text-foreground">{invoice.total}</p>
              <ChevronRight className="h-5 w-5 text-muted-foreground" />
            </Card>
          </button>
        ))}
        <HistoryNotice history={history} onSearch={retry} />
        <Button type="button" variant="outline" className="w-full" disabled={isLoading} onClick={showOlder}>{texts.older}</Button>
      </div>
    </div>
  );
}
