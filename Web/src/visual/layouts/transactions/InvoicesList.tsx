import { Button } from "@components/ui/button";
import { Card } from "@components/ui/card";
import { Badge } from "@components/ui/badge";
import { TimelineMonthNavigator } from "@components/TimelineMonthNavigator";
import { HistoryNotice, HistoryState } from "@components/HistoryNotice";
import { LoadingIndicator } from "@components/LoadingIndicator";
import { ArrowLeft, SlidersHorizontal } from "lucide-react";
import { TransactionItem } from "@components/TransactionItem";
import { Popover, PopoverContent, PopoverTrigger } from "@components/ui/popover";
import { Tabs, TabsList, TabsTrigger } from "@components/ui/tabs";
import { cn } from "@lib/utils";

import { InvoiceActions, InvoiceActionsViewModel } from "./InvoiceActions";

export default function InvoicesList({
  model: {
    navigate,
    creditCardName,
    filterView,
    setFilterView,
    monthLabel,
    monthRange,
    currentInvoice,
    filteredTransactions,
    groupedTransactions,
    goToPreviousMonth,
    goToNextMonth,
    isLoading,
    history,
    retry,
    actions,
  },
  embedded = false,
}: {
  model: InvoicesListViewModel;
  embedded?: boolean;
}) {
  const formatCurrency = (value: number) =>
    value.toLocaleString(CurrentLangInfo.short, {
      style: "currency",
      currency: "BRL",
      minimumFractionDigits: 2,
    });

  const texts = Lang.invoices;

  const content = (
    <div className="p-4 space-y-6 animate-fade-in pb-24">
      {filterView === "all" && groupedTransactions ? (
        <>
          {groupedTransactions.recurring.length > 0 && (
            <section className="space-y-3">
              <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider px-1">
                Recorrentes ({groupedTransactions.recurring.length})
              </h3>
              <div className="space-y-2">
                {groupedTransactions.recurring.map((transaction) => (
                  <TransactionItem key={transaction.id} {...transaction} />
                ))}
              </div>
            </section>
          )}
          {groupedTransactions.installments.length > 0 && (
            <section className="space-y-3">
              <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider px-1">
                Parcelados ({groupedTransactions.installments.length})
              </h3>
              <div className="space-y-2">
                {groupedTransactions.installments.map((transaction) => (
                  <TransactionItem key={transaction.id} {...transaction} />
                ))}
              </div>
            </section>
          )}
          {groupedTransactions.single.length > 0 && (
            <section className="space-y-3">
              <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider px-1">
                Avulsos ({groupedTransactions.single.length})
              </h3>
              <div className="space-y-2">
                {groupedTransactions.single.map((transaction) => (
                  <TransactionItem key={transaction.id} {...transaction} />
                ))}
              </div>
            </section>
          )}
        </>
      ) : (
        <div className="space-y-2">
          {filteredTransactions.map((transaction) => (
            <TransactionItem key={transaction.id} {...transaction} />
          ))}
        </div>
      )}
      {filterView === "all" && currentInvoice.difference !== 0 && (
        <Card className="flex items-center justify-between gap-4 border-dashed p-4">
          <div>
            <h4 className="font-semibold text-foreground">
              {currentInvoice.difference > 0 ? texts.missingTitle : texts.excessTitle}
            </h4>
            <p className="text-sm text-muted-foreground">
              {currentInvoice.difference > 0 ? texts.missingHint : texts.excessHint}
            </p>
          </div>
          <p className="whitespace-nowrap font-bold text-muted-foreground">
            {formatCurrency(Math.abs(currentInvoice.difference))}
          </p>
        </Card>
      )}
      {currentInvoice.duplicates.length > 0 && (
        <Card className="space-y-2 border-warning/50 p-4">
          <h4 className="font-semibold text-foreground">{texts.duplicatesTitle}</h4>
          <p className="text-sm text-muted-foreground">{texts.duplicatesHint}</p>
          <ul className="text-sm text-foreground">
            {currentInvoice.duplicates.map(({ id, total, isPaid }) => (
              <li key={id}>{formatCurrency(total)}{isPaid && ` • ${texts.paid}`}</li>
            ))}
          </ul>
        </Card>
      )}
      <HistoryNotice history={history} onSearch={retry} />
    </div>
  );

  return (
    <div className={cn(embedded ? "relative flex h-full min-h-0 flex-col" : "relative mx-auto max-w-7xl")}>
      <header className="sticky top-0 z-20 bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60 border-b border-border">
        <div className="p-4 grid grid-cols-[auto_1fr_auto] items-center gap-4">
          <div className="flex items-center gap-3">
            <Button
              variant="ghost"
              size="icon"
              onClick={() => navigate(new ToMoreRoute())}
            >
              <ArrowLeft className="h-5 w-5" />
            </Button>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-2xl font-bold text-foreground">{texts.title}</h1>
                <LoadingIndicator isLoading={isLoading} label={Lang.timeline.loadingEntries} />
              </div>
              <p className="text-sm text-muted-foreground">{creditCardName}</p>
            </div>
          </div>
          <TimelineMonthNavigator
            monthLabel={monthLabel}
            monthRange={monthRange}
            onPrevious={goToPreviousMonth}
            onNext={goToNextMonth}
            className="justify-self-center"
          />
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="outline" size="icon">
                <SlidersHorizontal className="h-4 w-4" />
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-56">
              <div className="space-y-2">
                <h4 className="font-semibold text-sm">Visualização</h4>
                <Tabs value={filterView} onValueChange={(v) => setFilterView(v as any)}>
                  <TabsList className="grid w-full grid-cols-2">
                    <TabsTrigger value="all" className="text-xs">Tudo</TabsTrigger>
                    <TabsTrigger value="recurring" className="text-xs">Recorrente</TabsTrigger>
                  </TabsList>
                  <TabsList className="grid w-full grid-cols-2 mt-1">
                    <TabsTrigger value="installments" className="text-xs">Parcelado</TabsTrigger>
                    <TabsTrigger value="single" className="text-xs">Avulso</TabsTrigger>
                  </TabsList>
                </Tabs>
              </div>
            </PopoverContent>
          </Popover>
        </div>

        {/* Invoice info card */}
        <Card className="m-4 p-4 bg-gradient-card border-border/50">
          <div className="flex items-start justify-between">
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <h3 className="font-semibold text-foreground">{currentInvoice.isCurrent ? texts.currentInvoice : texts.current}</h3>
                {currentInvoice.state === "open" && (
                  <Badge variant="outline" className="border-primary text-primary">{currentInvoice.suggestClose ? texts.toClose : texts.open}</Badge>
                )}
                {currentInvoice.state === "closed" && <Badge variant="secondary">{texts.closed}</Badge>}
                {currentInvoice.state === "paid" && <Badge variant="default" className="bg-success">{texts.paid}</Badge>}
              </div>
              <div className="text-sm text-muted-foreground space-y-1">
                <p>{texts.closesOn}: <span className="text-foreground font-medium">{currentInvoice.closeDate}</span></p>
                <p>{texts.dueOn}: <span className="text-foreground font-medium">{currentInvoice.dueDate}</span></p>
                {currentInvoice.payment && <p>{texts.paidOn(currentInvoice.payment.account, currentInvoice.payment.date)}</p>}
              </div>
            </div>
            <div className="text-right">
              <p className="text-xs text-muted-foreground mb-1">{texts.total}</p>
              <p className="text-2xl font-bold text-destructive">
                {formatCurrency(currentInvoice.totalAmount)}
              </p>
            </div>
          </div>
          <div className="mt-4 space-y-3">
            {currentInvoice.suggestClose && <p className="text-sm text-muted-foreground">{texts.suggestClose}</p>}
            <InvoiceActions
              key={currentInvoice.monthYear}
              model={actions}
              state={currentInvoice.state}
              total={currentInvoice.totalAmount}
              entriesTotal={currentInvoice.entriesTotal}
              formatCurrency={formatCurrency}
            />
          </div>
        </Card>
      </header>

      {embedded ? (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {content}
        </div>
      ) : content}
    </div>
  );
}

// Navigation Routes
export class InvoicesListRoute {}

export class ToMoreRoute extends InvoicesListRoute {}

export interface Transaction {
  id: number;
  title: string;
  category: string;
  amount: number;
  date: string;
  originalDate?: string;
  type: "expense" | "income";
  transactionType?: "recurring" | "credit" | "debit" | "invoice" | "transfer";
  installmentInfo?: string;
  tags?: string[];
  account: string;
  onClick?: () => void;
}

export interface Invoice {
  monthYear: string;
  closeDate: string;
  dueDate: string;
  /** The one a purchase made today goes to. */
  isCurrent: boolean;
  state: "open" | "closed" | "paid";
  /** The closing day passed and it is still open. */
  suggestClose: boolean;
  payment?: { account: string; date: string };
  totalAmount: number;
  entriesTotal: number;
  /** Total less the entries: positive for what was not registered. It is not an entry. */
  difference: number;
  /** Other invoices saved for the same month, out of the total. */
  duplicates: { id: string; total: number; isPaid: boolean }[];
  transactions: Transaction[];
}

export interface InvoicesListViewModel {
  navigate: (route: InvoicesListRoute) => void;
  creditCardName: string;
  filterView: "all" | "recurring" | "installments" | "single";
  setFilterView: (view: "all" | "recurring" | "installments" | "single") => void;
  monthLabel: string;
  monthRange: string;
  currentInvoice: Invoice;
  filteredTransactions: Transaction[];
  groupedTransactions: {
    recurring: Transaction[];
    installments: Transaction[];
    single: Transaction[];
  } | null;
  goToPreviousMonth: () => void;
  goToNextMonth: () => void;
  /** The invoice shown stays on the screen while another is loaded. */
  isLoading: boolean;
  history: HistoryState;
  retry: () => void;
  actions: InvoiceActionsViewModel;
}
