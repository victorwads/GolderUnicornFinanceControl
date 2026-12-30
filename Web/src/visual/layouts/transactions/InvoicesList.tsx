import { useState } from "react";
import { Button } from "@components/ui/button";
import { Card } from "@components/ui/card";
import { Label } from "@components/ui/label";
import { Skeleton } from "@components/ui/skeleton";
import { Switch } from "@components/ui/switch";
import { Checkbox } from "@components/ui/checkbox";
import { Badge } from "@components/ui/badge";
import { TimelineMonthNavigator } from "@components/TimelineMonthNavigator";
import { MissingValue } from "@components/CollectionStatus";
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
    selection,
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
      {selection.isActive && <SelectionBar selection={selection} />}
      {filterView === "all" && currentInvoice.carriedOver !== 0 && (
        <UnregisteredAmount
          title={currentInvoice.carriedOver > 0 ? texts.carriedOverTitle : texts.creditTitle}
          hint={texts.carriedOverHint}
          amount={formatCurrency(Math.abs(currentInvoice.carriedOver))}
        />
      )}
      {filterView === "all" && groupedTransactions ? (
        <>
          {groupedTransactions.recurring.length > 0 && (
            <section className="space-y-3">
              <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider px-1">
                Recorrentes ({groupedTransactions.recurring.length})
              </h3>
              <div className="space-y-2">
                {groupedTransactions.recurring.map((transaction) => (
                  <InvoiceEntry key={transaction.id} transaction={transaction} selection={selection} />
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
                  <InvoiceEntry key={transaction.id} transaction={transaction} selection={selection} />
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
                  <InvoiceEntry key={transaction.id} transaction={transaction} selection={selection} />
                ))}
              </div>
            </section>
          )}
        </>
      ) : (
        <div className="space-y-2">
          {filteredTransactions.map((transaction) => (
            <InvoiceEntry key={transaction.id} transaction={transaction} selection={selection} />
          ))}
        </div>
      )}
      {filterView === "all" && currentInvoice.difference !== 0 && (
        <UnregisteredAmount
          title={currentInvoice.difference > 0 ? texts.missingTitle : texts.excessTitle}
          hint={currentInvoice.difference > 0 ? texts.missingHint : texts.excessHint}
          amount={formatCurrency(Math.abs(currentInvoice.difference))}
        />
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
      {/* On a phone the header with the invoice takes half the screen, so it scrolls away with the entries */}
      <header className="z-20 bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60 border-b border-border sm:sticky sm:top-0">
        <div className="p-4 grid grid-cols-[minmax(0,1fr)_auto] sm:grid-cols-[auto_1fr_auto] items-center gap-4">
          <div className="flex min-w-0 items-center gap-3">
            <Button
              variant="ghost"
              size="icon"
              onClick={() => navigate(new ToMoreRoute())}
            >
              <ArrowLeft className="h-5 w-5" />
            </Button>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="truncate text-2xl font-bold text-foreground">{texts.title}</h1>
                <LoadingIndicator isLoading={isLoading} label={Lang.timeline.loadingEntries} />
              </div>
              <p className="truncate text-sm text-muted-foreground">{creditCardName}</p>
            </div>
          </div>
          <TimelineMonthNavigator
            monthLabel={monthLabel}
            monthRange={monthRange}
            onPrevious={goToPreviousMonth}
            onNext={goToNextMonth}
            className="order-last col-span-2 justify-self-center sm:order-none sm:col-span-1"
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
                {currentInvoice.isKnown && currentInvoice.state === "open" && (
                  <Badge variant="outline" className="border-primary text-primary">{currentInvoice.suggestClose ? texts.toClose : texts.open}</Badge>
                )}
                {currentInvoice.state === "closed" && <Badge variant="secondary">{texts.closed}</Badge>}
                {currentInvoice.state === "paid" && <Badge variant="default" className="bg-success">{currentInvoice.remaining > 0 ? texts.paidPartially : texts.paid}</Badge>}
              </div>
              <div className="text-sm text-muted-foreground space-y-1">
                <p>{texts.closesOn}: <span className="text-foreground font-medium">{currentInvoice.closeDate}</span></p>
                <p>{texts.dueOn}: <span className="text-foreground font-medium">{currentInvoice.dueDate}</span></p>
                {currentInvoice.payment && (
                  <p>{texts.paidOn(currentInvoice.payment.account, currentInvoice.payment.date, formatCurrency(currentInvoice.payment.amount))}</p>
                )}
                {currentInvoice.remaining > 0 && <p>{texts.remaining(formatCurrency(currentInvoice.remaining))}</p>}
                {currentInvoice.remaining < 0 && <p>{texts.paidInExcess(formatCurrency(-currentInvoice.remaining))}</p>}
              </div>
            </div>
            <div className="text-right">
              <p className="text-xs text-muted-foreground mb-1">{texts.total}</p>
              {history.status !== "complete" ? <MissingValue /> : !currentInvoice.isKnown ? <Skeleton className="h-8 w-28" /> : (
                <p className="text-2xl font-bold text-destructive">
                  {formatCurrency(currentInvoice.totalAmount)}
                </p>
              )}
            </div>
          </div>
          <div className="mt-4 space-y-3">
            {currentInvoice.suggestClose && <p className="text-sm text-muted-foreground">{texts.suggestClose}</p>}
            <InvoiceActions
              key={currentInvoice.monthYear}
              model={actions}
              state={currentInvoice.state}
              total={currentInvoice.totalAmount}
              knownTotal={currentInvoice.knownTotal}
              formatCurrency={formatCurrency}
            />
            {!selection.isActive && currentInvoice.transactions.length > 0 && (
              <Button type="button" size="sm" variant="ghost" disabled={!actions.canChange} onClick={selection.start}>
                {texts.selectPurchases}
              </Button>
            )}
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

/** Part of the invoice that is not an entry. */
function UnregisteredAmount({ title, hint, amount }: { title: string; hint: string; amount: string }) {
  return (
    <Card className="flex items-center justify-between gap-4 border-dashed p-4">
      <div>
        <h4 className="font-semibold text-foreground">{title}</h4>
        <p className="text-sm text-muted-foreground">{hint}</p>
      </div>
      <p className="whitespace-nowrap font-bold text-muted-foreground">{amount}</p>
    </Card>
  );
}

function InvoiceEntry({ transaction, selection }: { transaction: Transaction; selection: EntrySelection }) {
  if (!selection.isActive) return <TransactionItem {...transaction} />;
  const isSelected = selection.selected.has(transaction.id);
  return (
    <div className="flex items-center gap-3">
      <Checkbox
        checked={isSelected}
        aria-label={transaction.title}
        onCheckedChange={() => selection.toggle(transaction.id)}
      />
      <div className={cn("min-w-0 flex-1 rounded-lg", isSelected && "ring-2 ring-primary")}>
        <TransactionItem {...transaction} onClick={() => selection.toggle(transaction.id)} />
      </div>
    </div>
  );
}

function SelectionBar({ selection }: { selection: EntrySelection }) {
  const texts = Lang.invoices;
  const [withFollowing, setWithFollowing] = useState(true);
  const isDisabled = selection.selected.size === 0 || selection.isSaving;
  const move = (months: -1 | 1) => selection.move(months, selection.hasFollowing && withFollowing);
  return (
    <Card className="space-y-3 border-primary/40 p-4">
      <p className="text-sm text-muted-foreground">{texts.selectHint}</p>
      {selection.hasFollowing && (
        <div className="flex items-center gap-3">
          <Switch id="move-following" checked={withFollowing} onCheckedChange={setWithFollowing} />
          <Label htmlFor="move-following">{texts.withFollowing}</Label>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-auto text-sm font-medium" aria-live="polite">{texts.selectedCount(selection.selected.size)}</span>
        <Button type="button" size="sm" variant="ghost" onClick={selection.cancel}>{Lang.commons.cancel}</Button>
        <Button type="button" size="sm" disabled={isDisabled} onClick={() => move(-1)}>{texts.moveToPrevious}</Button>
        <Button type="button" size="sm" disabled={isDisabled} onClick={() => move(1)}>{texts.moveToNext}</Button>
      </div>
    </Card>
  );
}

// Navigation Routes
export class InvoicesListRoute {}

export class ToMoreRoute extends InvoicesListRoute {}

export interface Transaction {
  id: string;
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
  /** False while part of the month is missing: the state and the amounts are not of this invoice. */
  isKnown: boolean;
  monthYear: string;
  closeDate: string;
  dueDate: string;
  /** The one a purchase made today goes to. */
  isCurrent: boolean;
  state: "open" | "closed" | "paid";
  /** The closing day passed and it is still open. */
  suggestClose: boolean;
  payment?: { account: string; date: string; amount: number };
  /** Not paid of a paid invoice, or paid in excess when negative: it goes to the next one. */
  remaining: number;
  totalAmount: number;
  /** From the previous invoice: a debt when positive and a credit when negative. It is not an entry. */
  carriedOver: number;
  /** Entries and what was carried over. */
  knownTotal: number;
  /** Total less what is known: positive for what was not registered. It is not an entry. */
  difference: number;
  /** Other invoices saved for the same month, out of the total. */
  duplicates: { id: string; total: number; isPaid: boolean }[];
  transactions: Transaction[];
}

/** Purchases being moved to another invoice. */
export interface EntrySelection {
  isActive: boolean;
  isSaving: boolean;
  selected: Set<string>;
  /** Some of the selected ones have installments after them. */
  hasFollowing: boolean;
  start: () => void;
  cancel: () => void;
  toggle: (id: string) => void;
  /** -1 for the previous invoice and 1 for the next one. */
  move: (months: -1 | 1, withFollowing: boolean) => void;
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
  selection: EntrySelection;
}
