import { TransactionItem } from "@components/TransactionItem";
import { TimelineMonthNavigator } from "@components/TimelineMonthNavigator";
import { BalanceStatus, BalanceValue } from "@components/BalanceValue";
import { MissingValue } from "@components/CollectionStatus";
import { HistoryNotice, HistoryState } from "@components/HistoryNotice";
import { LoadingIndicator } from "@components/LoadingIndicator";
import { SpeedDial } from "@components/SpeedDial";
import { Card } from "@components/ui/card";
import { Button } from "@components/ui/button";
import { Input } from "@components/ui/input";
import { Filter, TrendingUp, TrendingDown, Search, MoreVertical, Download, Upload, Trash2, BarChart3, Rows3, CalendarDays, CalendarRange, Clock3, ListOrdered, Tag } from "lucide-react";
import { Skeleton } from "@components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from "@components/ui/dialog";
import { Label } from "@components/ui/label";
import { SelectList, SelectListOption } from "@components/ui/select-list";
import { Popover, PopoverContent, PopoverTrigger } from "@components/ui/popover";
import { Calendar } from "@components/ui/calendar";
import { CalendarIcon } from "lucide-react";
import { cn } from "@lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@components/ui/dropdown-menu";

interface TimelineProps {
  model: TimelineViewModel;
  embedded?: boolean;
}

export default function Timeline({ model, embedded = false }: TimelineProps) {
  const {
    texts,
    locale,
    navigate,
    isCompact,
    toggleCompact,
    hasActiveFilters,
    isTimeRangeFilterActive,
    monthLabel,
    monthRange,
    goToPreviousMonth,
    goToNextMonth,
    isSearchOpen,
    toggleSearch,
    timelineData,
    summary,
    balance,
    areTotalsMissing,
    balanceStatus,
    isLoading,
    history,
    searchHistory,
    cancelHistorySearch,
    searchText,
    setSearchText,
    isFilterModalOpen,
    closeFilters,
    filterAccounts,
    setFilterAccounts,
    timeFilterMode,
    setTimeFilterMode,
    filterMonthLabel,
    filterMonthRange,
    goToPreviousFilterMonth,
    goToNextFilterMonth,
    filterSince,
    setFilterSince,
    filterUntil,
    setFilterUntil,
    filterLastDays,
    setFilterLastDays,
    filterRecordLimit,
    setFilterRecordLimit,
    shouldShowRecordLimitWarning,
    filterCategories,
    setFilterCategories,
    filterTags,
    setFilterTags,
    accountOptions,
    categoryOptions,
    tagOptions,
    applyFilters,
    clearFilters,
    uncategorizedCount,
    refreshUncategorizedCount,
  } = model;

  const formatCurrency = (value: number) =>
    new Intl.NumberFormat(locale, {
      style: "currency",
      currency: "BRL",
      minimumFractionDigits: 2,
    }).format(value);

  const formatDate = (value?: Date) => (value ? value.toLocaleDateString(locale) : texts.selectDatePlaceholder);

  const content = (
    <div className="p-4 space-y-6 animate-fade-in pb-24">
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <Card className="lg:col-span-3 p-5 bg-gradient-card border border-border/50">
          {/* Sized by the values, not by the screen: the list pane is narrow on a wide screen */}
          <div className="flex flex-wrap gap-x-6 gap-y-4 [&>div]:flex-1">
            <div>
              <p className="text-xs text-muted-foreground mb-1">{texts.summaryIncomeLabel}</p>
              <div className="flex items-center gap-2">
                <TrendingUp className="h-4 w-4 text-success" />
                {areTotalsMissing ? <MissingValue /> : summary === null ? (
                  <Skeleton className="h-7 w-28" />
                ) : (
                  <p className="text-xl font-bold text-success">{formatCurrency(summary.income)}</p>
                )}
              </div>
            </div>
            <div>
              <p className="text-xs text-muted-foreground mb-1">{texts.summaryExpenseLabel}</p>
              <div className="flex items-center gap-2">
                <TrendingDown className="h-4 w-4 text-expense" />
                {areTotalsMissing ? <MissingValue /> : summary === null ? (
                  <Skeleton className="h-7 w-28" />
                ) : (
                  <p className="text-xl font-bold text-expense">{formatCurrency(summary.expense)}</p>
                )}
              </div>
            </div>
            <div>
              <p className="text-xs text-muted-foreground mb-1">{texts.summaryBalanceLabel}</p>
              <BalanceValue
                value={balance}
                status={balanceStatus}
                className="text-2xl font-bold text-foreground"
                skeletonClassName="h-8 w-32"
              />
            </div>
          </div>
        </Card>

        <div className="lg:col-span-3 space-y-6">
          {timelineData === null ? (
            <div className="space-y-6">
              {[1, 2, 3].map((item) => (
                <div key={item} className="space-y-2">
                  <Skeleton className="h-4 w-32 mb-3" />
                  <Skeleton className="h-20 w-full" />
                  <Skeleton className="h-20 w-full" />
                </div>
              ))}
            </div>
          ) : (
            Object.entries(timelineData).map(([period, transactions]) => (
              <section key={period}>
                <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-3 px-1">
                  {period}
                </h2>
                <div className="space-y-2">
                  {transactions.map((transaction) => (
                    <TransactionItem key={transaction.id} {...transaction} compact={isCompact} onClick={() => navigate(new ToEditTransactionRoute(transaction.id, transaction.type, transaction.transactionType))} />
                  ))}
                </div>
              </section>
            ))
          )}
          <HistoryNotice history={history} onSearch={searchHistory} onCancel={cancelHistorySearch} />
        </div>
      </div>
    </div>
  );

  return (
    <div className={cn(embedded ? "relative flex h-full min-h-0 flex-col" : "relative mx-auto max-w-7xl")}>
      <header className="sticky top-0 z-10 bg-background/80 backdrop-blur-[4px] border-b border-border/50">
        <div className="p-4 space-y-3">
          <div
            className={cn(
              "grid items-center gap-x-3 gap-y-2",
              // In the list pane, as on a phone, the month goes below so the buttons always fit
              embedded ? "grid-cols-[minmax(0,1fr)_auto]" : "grid-cols-[1fr_auto_1fr] max-[720px]:grid-cols-[1fr_auto]"
            )}
          >
            <div className="flex items-center gap-2 shrink-0 justify-self-start">
              <h1 className="text-lg font-bold text-foreground">{texts.title}</h1>
              <LoadingIndicator isLoading={isLoading} label={Lang.timeline.loadingEntries} />
            </div>

            {isTimeRangeFilterActive ? (
              <div className={cn("text-center justify-self-center max-[720px]:col-span-2 max-[720px]:row-start-2 max-[720px]:w-full max-[720px]:pt-1", embedded && "col-span-2 row-start-2 w-full pt-1")}>
                <p className="text-sm font-semibold text-foreground leading-tight">{monthRange}</p>
              </div>
            ) : (
              <TimelineMonthNavigator
                monthLabel={monthLabel}
                monthRange={monthRange}
                onPrevious={goToPreviousMonth}
                onNext={goToNextMonth}
                className={cn("justify-self-center max-[720px]:col-span-2 max-[720px]:row-start-2 max-[720px]:w-full max-[720px]:pt-1", embedded && "col-span-2 row-start-2 w-full pt-1")}
              />
            )}

            <div className="flex items-center gap-1 shrink-0 justify-self-end">
              <Button
                variant="ghost"
                size="icon"
                className={cn("h-8 w-8", isSearchOpen && "bg-accent")}
                onClick={toggleSearch}
              >
                <Search className="h-4 w-4" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className={cn("h-8 w-8", isCompact && "bg-primary text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground")}
                onClick={toggleCompact}
                title={texts.compactViewTitle}
              >
                <Rows3 className="h-4 w-4" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className={cn("h-8 w-8", hasActiveFilters && "bg-accent")}
                onClick={() => navigate(new ToOpenFiltersRoute())}
                title={texts.filtersButtonTitle}
              >
                <Filter className="h-4 w-4" />
              </Button>
              <DropdownMenu onOpenChange={(open) => open && refreshUncategorizedCount()}>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="icon" className="h-9 w-9" aria-label={Lang.timeline.moreActions}>
                    <MoreVertical className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-48">
                  {uncategorizedCount > 0 && (
                    <DropdownMenuItem onClick={() => navigate(new ToCategoryReviewRoute())}>
                      <Tag className="h-4 w-4 mr-2" />
                      {texts.uncategorizedLabel(uncategorizedCount)}
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem onClick={() => navigate(new ToImportRoute())}>
                    <Upload className="h-4 w-4 mr-2" />
                    {texts.importTransactionsLabel}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => navigate(new ToExportRoute())}>
                    <Download className="h-4 w-4 mr-2" />
                    {texts.exportTransactionsLabel}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => navigate(new ToStatisticsRoute())}>
                    <BarChart3 className="h-4 w-4 mr-2" />
                    {texts.statisticsLabel}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem className="text-destructive" onClick={() => navigate(new ToClearHistoryRoute())}>
                    <Trash2 className="h-4 w-4 mr-2" />
                    {texts.clearHistoryLabel}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>

          {isSearchOpen && (
            <div className="relative animate-fade-in">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder={texts.searchPlaceholder}
                value={searchText}
                onChange={(event) => setSearchText(event.target.value)}
                className="pl-9 bg-background"
                autoFocus
              />
            </div>
          )}
        </div>
      </header>

      {embedded ? (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {content}
        </div>
      ) : content}

      <SpeedDial embedded={embedded} />

      <Dialog open={isFilterModalOpen} onOpenChange={(value) => !value && closeFilters()}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>{texts.filtersTitle}</DialogTitle>
            <DialogDescription className="sr-only">
              {texts.filtersTitle}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-4 rounded-xl border border-border/60 bg-muted/20 p-4">
              <Label>{texts.filtersTimeLabel}</Label>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button
                  variant={timeFilterMode === "month" ? "default" : "outline"}
                  onClick={() => setTimeFilterMode("month")}
                  className="justify-start gap-2"
                >
                  <CalendarDays className="h-4 w-4 shrink-0" />
                  {texts.timeModeMonthLabel}
                </Button>
                <Button
                  variant={timeFilterMode === "range" ? "default" : "outline"}
                  onClick={() => setTimeFilterMode("range")}
                  className="justify-start gap-2"
                >
                  <CalendarRange className="h-4 w-4 shrink-0" />
                  {texts.timeModeRangeLabel}
                </Button>
                <Button
                  variant={timeFilterMode === "last-days" ? "default" : "outline"}
                  onClick={() => setTimeFilterMode("last-days")}
                  className="justify-start gap-2"
                >
                  <Clock3 className="h-4 w-4 shrink-0" />
                  {texts.timeModeLastDaysLabel}
                </Button>
                <Button
                  variant={timeFilterMode === "last-records" ? "default" : "outline"}
                  onClick={() => setTimeFilterMode("last-records")}
                  className="justify-start gap-2"
                >
                  <ListOrdered className="h-4 w-4 shrink-0" />
                  {texts.timeModeLastRecordsLabel}
                </Button>
              </div>

              <div className="h-px bg-border/70" />

              {timeFilterMode === "month" && (
                <TimelineMonthNavigator
                  monthLabel={filterMonthLabel}
                  monthRange={filterMonthRange}
                  onPrevious={goToPreviousFilterMonth}
                  onNext={goToNextFilterMonth}
                  className="rounded-lg border border-border/70 bg-background px-2 py-2"
                />
              )}

              {timeFilterMode === "range" && (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <div>
                    <Label>{texts.filtersSinceLabel}</Label>
                    <Popover>
                      <PopoverTrigger asChild>
                        <Button
                          variant="outline"
                          className={cn(
                            "w-full justify-start text-left font-normal",
                            !filterSince && "text-muted-foreground"
                          )}
                        >
                          <CalendarIcon className="mr-2 h-4 w-4" />
                          {formatDate(filterSince)}
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent className="w-auto p-0" align="start">
                        <Calendar
                          mode="single"
                          selected={filterSince}
                          onSelect={setFilterSince}
                          initialFocus
                          className="pointer-events-auto"
                        />
                      </PopoverContent>
                    </Popover>
                  </div>

                  <div>
                    <Label>{texts.filtersUntilLabel}</Label>
                    <Popover>
                      <PopoverTrigger asChild>
                        <Button
                          variant="outline"
                          className={cn(
                            "w-full justify-start text-left font-normal",
                            !filterUntil && "text-muted-foreground"
                          )}
                        >
                          <CalendarIcon className="mr-2 h-4 w-4" />
                          {formatDate(filterUntil)}
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent className="w-auto p-0" align="start">
                        <Calendar
                          mode="single"
                          selected={filterUntil}
                          onSelect={setFilterUntil}
                          initialFocus
                          className="pointer-events-auto"
                        />
                      </PopoverContent>
                    </Popover>
                  </div>
                </div>
              )}

              {timeFilterMode === "last-days" && (
                <div>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {[30, 90, 180].map((days) => (
                      <Button
                        key={days}
                        variant={filterLastDays === days ? "default" : "outline"}
                        onClick={() => setFilterLastDays(days)}
                      >
                        {days === 30
                          ? texts.timePreset30DaysLabel
                          : days === 90
                            ? texts.timePreset90DaysLabel
                            : texts.timePreset180DaysLabel}
                      </Button>
                    ))}
                  </div>
                </div>
              )}

              {timeFilterMode === "last-records" && (
                <div>
                  <Label htmlFor="record-limit">{texts.recordsLimitLabel}</Label>
                  <Input
                    id="record-limit"
                    type="number"
                    min={1}
                    step={1}
                    value={filterRecordLimit}
                    onChange={(event) => setFilterRecordLimit(event.target.value)}
                    placeholder={texts.recordsLimitPlaceholder}
                    className="mt-2"
                  />
                  {shouldShowRecordLimitWarning && (
                    <p className="mt-2 text-sm text-amber-600">{texts.recordsLimitWarning(2500)}</p>
                  )}
                </div>
              )}
            </div>

            <div className="h-px bg-border/70" />

            <div>
              <Label htmlFor="account">{texts.filtersAccountLabel}</Label>
              <SelectList
                options={accountOptions}
                value={filterAccounts}
                onChange={(value) => setFilterAccounts(Array.isArray(value) ? value : value ? [value] : [])}
                placeholder={texts.selectAccountPlaceholder}
                multiple={true}
              />
            </div>

            <div>
              <Label>{texts.filtersCategoriesLabel}</Label>
              <div className="mt-2">
                <SelectList
                  options={categoryOptions}
                  value={filterCategories}
                  onChange={(value) => setFilterCategories(Array.isArray(value) ? value : value ? [value] : [])}
                  placeholder={texts.selectCategoriesPlaceholder}
                  allowSelectHeader={true}
                  multiple={true}
                />
              </div>
            </div>

            <div>
              <Label>{texts.filtersTagsLabel}</Label>
              <div className="mt-2">
                <SelectList
                  options={tagOptions}
                  value={filterTags}
                  onChange={(value) => setFilterTags(Array.isArray(value) ? value : value ? [value] : [])}
                  placeholder={texts.selectTagsPlaceholder}
                  multiple={true}
                />
              </div>
            </div>
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={clearFilters}>
              {texts.clearFiltersLabel}
            </Button>
            <Button onClick={applyFilters}>
              {texts.applyFiltersLabel}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export interface FilterData {
  account?: string;
  since?: Date;
  until?: Date;
  categories: string[];
}

export interface Transaction {
  id: string;
  title: string;
  category: string;
  categoryIconName?: string;
  categoryColor?: string;
  amount: number;
  date: string;
  type: "income" | "expense";
  account: string;
  isPaid: boolean;
  transactionType: "debit" | "credit" | "recurring" | "invoice" | "transfer" | undefined;
  tags: string[];
}

export interface TimelineData {
  [key: string]: Transaction[];
}

export interface TimelineTexts {
  title: string;
  subtitle: string;
  searchPlaceholder: string;
  compactViewTitle: string;
  filtersButtonTitle: string;
  uncategorizedLabel: (count: number) => string;
  importTransactionsLabel: string;
  exportTransactionsLabel: string;
  statisticsLabel: string;
  clearHistoryLabel: string;
  summaryIncomeLabel: string;
  summaryExpenseLabel: string;
  summaryBalanceLabel: string;
  filtersTitle: string;
  filtersTimeLabel: string;
  filtersAccountLabel: string;
  filtersSinceLabel: string;
  filtersUntilLabel: string;
  filtersCategoriesLabel: string;
  filtersTagsLabel: string;
  timeModeMonthLabel: string;
  timeModeRangeLabel: string;
  timeModeLastDaysLabel: string;
  timeModeLastRecordsLabel: string;
  timePreset30DaysLabel: string;
  timePreset90DaysLabel: string;
  timePreset180DaysLabel: string;
  recordsLimitLabel: string;
  recordsLimitPlaceholder: string;
  recordsLimitWarning: (count: number) => string;
  lastDaysLabel: (days: number) => string;
  lastRecordsLabel: (count: number) => string;
  selectAccountPlaceholder: string;
  selectDatePlaceholder: string;
  selectCategoriesPlaceholder: string;
  selectTagsPlaceholder: string;
  clearFiltersLabel: string;
  applyFiltersLabel: string;
}

export interface TimelineViewModel {
  navigate: (route: TimelineRoute) => void;
  texts: TimelineTexts;
  locale: string;
  isCompact: boolean;
  toggleCompact: () => void;
  hasActiveFilters: boolean;
  isTimeRangeFilterActive: boolean;
  monthKey: string;
  monthLabel: string;
  monthRange: string;
  goToPreviousMonth: () => void;
  goToNextMonth: () => void;
  isSearchOpen: boolean;
  toggleSearch: () => void;
  timelineData: TimelineData | null;
  /** The balance is null until it is known. */
  summary: { income: number; expense: number } | null;
  balance: number | null;
  /** Entries of the period are missing, so the income and the expenses cannot be shown. */
  areTotalsMissing: boolean;
  balanceStatus: BalanceStatus;
  /** The items shown stay on the screen while others are loaded. */
  isLoading: boolean;
  history: HistoryState;
  searchHistory: () => void;
  cancelHistorySearch: () => void;
  searchText: string;
  setSearchText: (value: string) => void;
  isFilterModalOpen: boolean;
  closeFilters: () => void;
  filterAccounts: string[];
  setFilterAccounts: (value: string[]) => void;
  timeFilterMode: "month" | "range" | "last-days" | "last-records";
  setTimeFilterMode: (value: "month" | "range" | "last-days" | "last-records") => void;
  filterMonthLabel: string;
  filterMonthRange: string;
  goToPreviousFilterMonth: () => void;
  goToNextFilterMonth: () => void;
  filterSince?: Date;
  setFilterSince: (value?: Date) => void;
  filterUntil?: Date;
  setFilterUntil: (value?: Date) => void;
  filterLastDays: number;
  setFilterLastDays: (value: number) => void;
  filterRecordLimit: string;
  setFilterRecordLimit: (value: string) => void;
  shouldShowRecordLimitWarning: boolean;
  filterCategories: string[];
  setFilterCategories: (value: string[]) => void;
  filterTags: string[];
  setFilterTags: (value: string[]) => void;
  accountOptions: SelectListOption[];
  categoryOptions: SelectListOption[];
  tagOptions: SelectListOption[];
  applyFilters: () => void;
  clearFilters: () => void;
  /** Entries without a category, in all periods and accounts; 0 until it is counted. */
  uncategorizedCount: number;
  refreshUncategorizedCount: () => void;
}

export class TimelineRoute {}
export class ToOpenFiltersRoute extends TimelineRoute {}
export class ToImportRoute extends TimelineRoute {}
export class ToCategoryReviewRoute extends TimelineRoute {}
export class ToExportRoute extends TimelineRoute {}
export class ToStatisticsRoute extends TimelineRoute {}
export class ToClearHistoryRoute extends TimelineRoute {}
export class ToEditTransactionRoute extends TimelineRoute {
  constructor(
    public readonly transactionId: string,
    public readonly type: "income" | "expense",
    public readonly transactionType: "debit" | "credit" | "recurring" | "invoice" | "transfer" | undefined
  ) {
    super();
  }
}
