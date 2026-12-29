import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";

import getRepositories, { waitUntilReady } from "@repositories";
import { getBalanceStatus, getServices, sumBalances, TimelineFilterParams } from "@services";
import {
  AccountsRegistry,
  CreditCardRegistry,
  InvoiceTransaction,
  RegistryType,
  RegistryWithDetails,
  TransferTransaction,
} from "@models";
import { useUncategorizedCount } from "@features/categorization";
import routes from "@features/navigate";
import FinancialMonthPeriod, { Month, MonthKey } from "@utils/FinancialMonthPeriod";
import { SelectListOption } from "@components/ui/select-list";
import { buildHierarchicalCategoryOptions } from "@pages/categories/categorySelectOptions";
import { parseLocalDate, toDateInputValue } from "@utils/LocalDate";
import {
  TimelineData,
  TimelineRoute,
  TimelineTexts,
  TimelineViewModel,
  ToClearHistoryRoute,
  ToEditTransactionRoute,
  ToExportRoute,
  ToCategoryReviewRoute,
  ToImportRoute,
  ToOpenFiltersRoute,
  ToStatisticsRoute,
  Transaction,
} from "@layouts/core/Timeline";
import { TimelineParam } from "@features/tabs/timeline/TimelineScreen.model";

import type { BalanceStatus } from "@components/BalanceValue";
import type { HistoryState } from "@components/HistoryNotice";
import { retryWhileMissing } from "./retryWhileMissing";
import { summarizeTransactions } from "./transactionSummary";

const FILTER_ACCOUNT_PARAM = "account";
const RECORD_WARNING_THRESHOLD = 2500;
const UNDATED_GROUP = "Sem data";
const FIRST_DATE = new Date(1900, 0, 1);
/** Longer periods are read in parts, without keeping every entry in memory. */
const MAX_PERIOD_IN_MEMORY_MS = 370 * 24 * 60 * 60 * 1000;
const SEARCH_DELAY_MS = 300;
const UPDATE_DELAY_MS = 100;

type TimelineTimeFilterMode = "month" | "range" | "last-days" | "last-records";

type RouteState = {
  accountIds: string[];
  timeMode: TimelineTimeFilterMode;
  month: Month;
  period?: { start: Date; end: Date };
  filterSince?: Date;
  filterUntil?: Date;
  lastDays?: number;
  recordLimit?: number;
  categoryIds: string[];
  tags: string[];
};

function parsePositiveInteger(value: string | null): number | undefined {
  if (!value) return undefined;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function startOfDay(date: Date): Date {
  const next = new Date(date);
  next.setHours(0, 0, 0, 0);
  return next;
}

function endOfDay(date: Date): Date {
  const next = new Date(date);
  next.setHours(23, 59, 59, 999);
  return next;
}

function subtractDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() - days);
  return next;
}

function buildTimelinePath() {
  return "/timeline";
}

function buildTimelineSearch(params: URLSearchParams): string {
  const query = params.toString();
  return query ? `?${query}` : "";
}

function getTransactionRoute(item: RegistryWithDetails, search: string): string {
  const { registry } = item;

  if (registry instanceof InvoiceTransaction) {
    return routes.timelineInvoice(registry.cardId, registry.name, search);
  }
  if (registry instanceof TransferTransaction || registry.type === RegistryType.TRANSFER) {
    return routes.timelineTransfer(registry.id, search);
  }
  if (registry instanceof CreditCardRegistry) {
    return routes.timelineCredit(registry.id, search);
  }
  return routes.timelineDebit(registry.id, search);
}

function getTransactionType(item: RegistryWithDetails): Transaction["transactionType"] {
  const { registry } = item;

  if (registry instanceof InvoiceTransaction) return "invoice";
  if (registry instanceof TransferTransaction || registry.type === RegistryType.TRANSFER) return "transfer";
  if (registry instanceof CreditCardRegistry) return "credit";
  if (registry.type === RegistryType.ACCOUNT_RECURRENT || registry.type === RegistryType.CREDIT_RECURRENT) {
    return "recurring";
  }
  if (registry instanceof AccountsRegistry) return "debit";

  return undefined;
}

export function useTimelineModel(): TimelineViewModel {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();

  const [timelineData, setTimelineData] = useState<TimelineData | null>(null);
  const [totals, setTotals] = useState<{ income: number; expense: number } | null>(null);
  const [balance, setBalance] = useState<number | null>(null);
  const [balanceStatus, setBalanceStatus] = useState<BalanceStatus>("loading");
  const [isLoading, setIsLoading] = useState(false);
  const [history, setHistory] = useState<HistoryState>({ status: "complete" });
  /** What the person chose in the notice of missing history, for the request it was about. */
  const [choice, setChoice] = useState<{ request: string; useServer: boolean; attempt: number } | null>(null);
  const [searchText, setSearchText] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isCompact, setIsCompact] = useState(() => localStorage.getItem("timeline-compact-mode") === "true");
  const [filterAccounts, setFilterAccounts] = useState<string[]>([]);
  const [timeFilterMode, setTimeFilterMode] = useState<TimelineTimeFilterMode>("month");
  const [filterMonth, setFilterMonth] = useState<Month>(() => new FinancialMonthPeriod().getMonthForDate(new Date()));
  const [filterSince, setFilterSince] = useState<Date | undefined>();
  const [filterUntil, setFilterUntil] = useState<Date | undefined>();
  const [filterLastDays, setFilterLastDays] = useState<number>(30);
  const [filterRecordLimit, setFilterRecordLimit] = useState<string>("500");
  const [filterCategories, setFilterCategories] = useState<string[]>([]);
  const [filterTags, setFilterTags] = useState<string[]>([]);
  const [accountOptions, setAccountOptions] = useState<SelectListOption[]>([]);
  const [categoryOptions, setCategoryOptions] = useState<SelectListOption[]>([]);
  const [tagOptions, setTagOptions] = useState<SelectListOption[]>([]);
  const { uncategorizedCount, refreshUncategorizedCount } = useUncategorizedCount();
  const routeTargetsRef = useRef<Record<string, string>>({});

  const locale = CurrentLangInfo.short;
  const isFilterModalOpen = location.pathname === "/timeline/filters";

  const routeState = useMemo<RouteState>(() => {
    let fallbackPeriod = new FinancialMonthPeriod();
  
    try {
      const { timeline } = getServices();
      fallbackPeriod = timeline.period;
    } catch {
      // The timeline route can render before repositories bootstrap on refresh.
    }

    const monthParam = searchParams.get(TimelineParam.MONTH);
    const requestedTimeMode = searchParams.get(TimelineParam.TIME_MODE) as TimelineTimeFilterMode | null;
    const since = parseLocalDate(searchParams.get(TimelineParam.FROM) ?? "");
    const until = parseLocalDate(searchParams.get(TimelineParam.TO) ?? "");
    const lastDays = parsePositiveInteger(searchParams.get(TimelineParam.LAST_DAYS));
    const recordLimit = parsePositiveInteger(searchParams.get(TimelineParam.RECORD_LIMIT));
    const accountIds = searchParams.get(FILTER_ACCOUNT_PARAM)?.split(",").filter(Boolean) ?? [];
    const fallbackMonth = fallbackPeriod.getMonthForDate(new Date());
    const month = monthParam ? Month.fromKey(monthParam as MonthKey) : since ? Month.fromDate(since) : fallbackMonth;
    const today = new Date();

    let timeMode: TimelineTimeFilterMode = "month";
    if (requestedTimeMode === "last-records" && recordLimit) {
      timeMode = "last-records";
    } else if (requestedTimeMode === "last-days" && lastDays) {
      timeMode = "last-days";
    } else if (requestedTimeMode === "range" && (since || until)) {
      timeMode = "range";
    }

    const period = (() => {
      switch (timeMode) {
        case "range": {
          const start = since ? startOfDay(since) : FIRST_DATE;
          const end = endOfDay(until || today);
          return { start, end };
        }
        case "last-days": {
          const safeLastDays = lastDays || 30;
          const end = endOfDay(today);
          return { start: startOfDay(subtractDays(today, safeLastDays - 1)), end };
        }
        case "last-records":
          return undefined;
        case "month":
        default:
          return fallbackPeriod.getMonthPeriod(month);
      }
    })();

    return {
      accountIds,
      timeMode,
      month,
      period,
      filterSince: since,
      filterUntil: until,
      lastDays,
      recordLimit,
      categoryIds: searchParams.get(TimelineParam.CATEGORY)?.split(",").filter(Boolean) ?? [],
      tags: searchParams.get(TimelineParam.TAGS)?.split(",").filter(Boolean) ?? [],
    };
  }, [searchParams]);

  const isTimeRangeFilterActive = routeState.timeMode !== "month";
  const hasActiveFilters = Boolean(
    routeState.accountIds.length ||
    routeState.categoryIds.length ||
    routeState.tags.length ||
    isTimeRangeFilterActive
  );

  useEffect(() => {
    localStorage.setItem("timeline-compact-mode", JSON.stringify(isCompact));
  }, [isCompact]);

  useEffect(() => {
    setFilterAccounts(routeState.accountIds);
    setTimeFilterMode(routeState.timeMode);
    setFilterMonth(routeState.month);
    setFilterSince(routeState.filterSince);
    setFilterUntil(routeState.filterUntil);
    setFilterLastDays(routeState.lastDays || 30);
    setFilterRecordLimit(routeState.recordLimit ? String(routeState.recordLimit) : "500");
    setFilterCategories(routeState.categoryIds);
    setFilterTags(routeState.tags);
  }, [routeState]);

  useEffect(() => {
    if (searchText) setIsSearchOpen(true);
    const timer = setTimeout(() => setSearchQuery(searchText.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [searchText]);

  const syncReferenceData = useCallback(() => {
    const repositories = getRepositories();
    const accounts = repositories.accounts.getCacheWithBank(true).map((account) => ({
      value: account.id,
      label: account.name,
      iconUrl: account.bank.logoUrl,
      backgroundColor: account.color,
    }));
    const categories = buildHierarchicalCategoryOptions(repositories.categories.getCache());

    setAccountOptions(accounts);
    setCategoryOptions(categories);
  }, []);

  // Every tag ever used, from what is on this device, only when the filters are open
  useEffect(() => {
    if (!isFilterModalOpen) return;
    const controller = new AbortController();
    const tags = new Set<string>();
    waitUntilReady("accounts")
      .then(() => getRepositories().accountTransactions.walkLocal({ signal: controller.signal }, (entries) => {
        entries.forEach((entry) => entry.tags?.forEach((tag) => tags.add(tag)));
      }))
      .then(() => {
        if (controller.signal.aborted) return;
        setTagOptions([...tags]
          .sort((a, b) => a.localeCompare(b, CurrentLangInfo.short))
          .map((tag) => ({ label: tag, value: tag })));
      })
      .catch((error) => console.error("Could not list the tags", error));
    return () => controller.abort();
  }, [isFilterModalOpen]);

  const showItems = useCallback((registries: RegistryWithDetails[]) => {
    const currentSearch = buildTimelineSearch(new URLSearchParams(searchParams));
    const grouped = registries.reduce<TimelineData>((acc, item) => {
      const targetRoute = getTransactionRoute(item, currentSearch);
      routeTargetsRef.current[item.registry.id] = targetRoute;

      const { date } = item.registry;
      const hasDate = !!date && !Number.isNaN(date.getTime());
      const key = !hasDate ? UNDATED_GROUP : date.toLocaleDateString(locale, {
        weekday: "long",
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
      });

      const mapped: Transaction = {
        id: item.registry.id,
        title: item.registry.description,
        category: item.category?.name || "Sem categoria",
        categoryIconName: item.category?.icon,
        categoryColor: item.category?.color,
        amount: item.registry.value,
        date: !hasDate ? "" : date.toLocaleTimeString(locale, {
          hour: "2-digit",
          minute: "2-digit",
        }),
        type: item.registry.value >= 0 ? "income" : "expense",
        account: item.sourceName,
        isPaid: item.registry.paid,
        transactionType: getTransactionType(item),
        tags: item.registry.tags || [],
      };

      if (!acc[key]) acc[key] = [];
      acc[key].push(mapped);
      return acc;
    }, {});

    const { accountIds } = routeState;
    setTotals(summarizeTransactions(
      registries,
      // Without a filter the timeline shows every account that is not archived.
      (id) => accountIds.length > 0 ? accountIds.includes(id) : !getRepositories().accounts.getLocalById(id)?.archived,
      accountIds.length === 1
    ));
    setTimelineData(grouped);
  }, [locale, routeState, searchParams]);

  // Searching all the history on the server is only done when asked
  const request = `${searchParams}|${searchQuery}`;
  const useServer = choice?.request === request ? choice.useServer : !searchQuery;
  const attempt = choice?.request === request ? choice.attempt : 0;

  // What is on the screen stays there until the new items are ready
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let dispose: Array<() => void> = [];
    let timer: ReturnType<typeof setTimeout> | undefined;

    const { period, accountIds, categoryIds, tags, timeMode, recordLimit } = routeState;
    const filters: TimelineFilterParams = {
      period: searchQuery ? undefined : period,
      accountIds, categoryIds, tags,
      limit: timeMode === "last-records" ? recordLimit : undefined,
      search: searchQuery,
    };
    const fitsInMemory = !!filters.period
      && filters.period.end.getTime() - filters.period.start.getTime() <= MAX_PERIOD_IN_MEMORY_MS;

    let isHeld = false;
    const showPeriod = async () => {
      const { timeline } = getServices();
      const showFromMemory = (evenIfEmpty: boolean) => {
        if (signal.aborted) return;
        const items = timeline.getAccountItems(filters);
        if (items.length > 0 || evenIfEmpty) showItems(items);
      };
      if (!isHeld) dispose.push(timeline.holdPeriod(filters.period!));
      isHeld = true;
      const complete = await timeline.loadPeriod(filters.period!, () => showFromMemory(false));
      showFromMemory(true);
      return complete;
    };
    const showFound = async () => {
      const onVisit = (date: Date) => {
        if (signal.aborted || !useServer) return;
        setHistory({ status: "searching", progress: date.toLocaleDateString(locale, { month: "long", year: "numeric" }) });
      };
      if (useServer) setHistory({ status: "searching" });
      const { items, complete } = await getServices().timeline.findAccountItems(filters, {
        signal, localOnly: !useServer, onProgress: showItems, onVisit,
      });
      if (!signal.aborted) showItems(items);
      return complete;
    };
    let isRunning = false;
    // Brings what was missing, and with it the notice goes away
    const retry = retryWhileMissing(() => { if (!isRunning) load(); });
    const load = async () => {
      isRunning = true;
      let isComplete = false;
      setIsLoading(true);
      try {
        await waitUntilReady("accounts", "banks", "categories", "creditCards");
        if (signal.aborted) return;
        syncReferenceData();
        isComplete = await (fitsInMemory ? showPeriod() : showFound());
        if (signal.aborted) return;
        if (isComplete) setHistory({ status: "complete" });
        else if (navigator.onLine === false) setHistory({ status: "offline" });
        else setHistory({ status: fitsInMemory || useServer ? "failed" : "partial" });
      } catch (error) {
        console.error("Could not load the timeline", error);
        if (!signal.aborted) setHistory({ status: navigator.onLine === false ? "offline" : "failed" });
      } finally {
        isRunning = false;
        if (!signal.aborted) {
          setIsLoading(false);
          // Online, a search only goes on when the person asks
          retry.setMissing(!isComplete && (fitsInMemory || navigator.onLine === false));
        }
      }
    };
    const update = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        syncReferenceData();
        if (fitsInMemory) showItems(getServices().timeline.getAccountItems(filters));
        else load();
      }, UPDATE_DELAY_MS);
    };

    load().then(() => {
      if (signal.aborted) return;
      const { accounts, categories, accountTransactions, creditCards, creditCardsInvoices } = getRepositories();
      dispose.push(
        ...[accounts, categories, accountTransactions, creditCards, creditCardsInvoices]
          .map((repository) => repository.addUpdatedEventListenner(update))
      );
    });

    return () => {
      controller.abort();
      clearTimeout(timer);
      retry.stop();
      dispose.forEach((stop) => stop());
    };
  }, [attempt, locale, routeState, searchQuery, showItems, syncReferenceData, useServer]);

  // The balance at the end of the period, or the current one
  useEffect(() => {
    let active = true;
    let stop: (() => void) | undefined;
    const { accountIds, period } = routeState;
    // The one on the screen is of another period or accounts
    setBalanceStatus("loading");

    waitUntilReady("accounts").then(() => {
      if (!active) return;
      const { balance } = getServices();
      stop = balance.watch(
        () => accountIds.length > 0 ? accountIds : getRepositories().accounts.getCache(true).map(({ id }) => id),
        period?.end,
        (result) => {
          const { accounts } = result;
          const status = getBalanceStatus(result);
          const total = accountIds.length > 0 ? sumBalances(accounts.values()) : balance.sumTimeline(accounts);
          setBalance(status === "unavailable" ? null : total);
          setBalanceStatus(status);
        },
      );
    });
    return () => {
      active = false;
      stop?.();
    };
  }, [routeState]);

  function updateMonth(month: Month) {
    const params = new URLSearchParams(searchParams);
    params.set(TimelineParam.MONTH, month.key);
    params.delete(TimelineParam.TIME_MODE);
    params.delete(TimelineParam.FROM);
    params.delete(TimelineParam.TO);
    params.delete(TimelineParam.LAST_DAYS);
    params.delete(TimelineParam.RECORD_LIMIT);
    navigate(`${buildTimelinePath()}${buildTimelineSearch(params)}`);
  }

  function closeFilters() {
    navigate(`${buildTimelinePath()}${buildTimelineSearch(new URLSearchParams(searchParams))}`);
  }

  function applyFilters() {
    const params = new URLSearchParams();

    if (filterCategories.length) params.set(TimelineParam.CATEGORY, filterCategories.join(","));
    if (filterTags.length) params.set(TimelineParam.TAGS, filterTags.join(","));
    if (filterAccounts.length) params.set(FILTER_ACCOUNT_PARAM, filterAccounts.join(","));

    switch (timeFilterMode) {
      case "range":
        params.set(TimelineParam.TIME_MODE, "range");
        if (filterSince) params.set(TimelineParam.FROM, toDateInputValue(filterSince));
        if (filterUntil) params.set(TimelineParam.TO, toDateInputValue(filterUntil));
        break;

      case "last-days":
        params.set(TimelineParam.TIME_MODE, "last-days");
        params.set(TimelineParam.LAST_DAYS, String(filterLastDays));
        break;

      case "last-records": {
        const limit = parsePositiveInteger(filterRecordLimit);
        params.set(TimelineParam.TIME_MODE, "last-records");
        params.set(TimelineParam.RECORD_LIMIT, String(limit || 500));
        break;
      }

      case "month":
      default:
        params.set(TimelineParam.MONTH, filterMonth.key);
        break;
    }

    navigate(`${buildTimelinePath()}${buildTimelineSearch(params)}`);
  }

  function clearFilters() {
    setFilterAccounts([]);
    setTimeFilterMode("month");
    setFilterSince(undefined);
    setFilterUntil(undefined);
    setFilterLastDays(30);
    setFilterRecordLimit("500");
    setFilterCategories([]);
    setFilterTags([]);
    navigate(buildTimelinePath());
  }

  function handleNavigation(route: TimelineRoute) {
    switch (true) {
      case route instanceof ToOpenFiltersRoute: {
        const params = new URLSearchParams(searchParams);
        if (routeState.accountIds.length) params.set(FILTER_ACCOUNT_PARAM, routeState.accountIds.join(","));
        navigate(`/timeline/filters${buildTimelineSearch(params)}`);
        break;
      }

      case route instanceof ToImportRoute:
        navigate(routes.timelineImport(routeState.accountIds[0] || undefined));
        break;

      case route instanceof ToCategoryReviewRoute:
        navigate(routes.timelineUncategorized(buildTimelineSearch(new URLSearchParams(searchParams))));
        break;

      case route instanceof ToEditTransactionRoute: {
        const target = routeTargetsRef.current[route.transactionId];
        if (target) navigate(target);
        break;
      }

      case route instanceof ToExportRoute:
      case route instanceof ToStatisticsRoute:
      case route instanceof ToClearHistoryRoute:
        window.alert("Esta ação ainda não foi migrada para a nova timeline.");
        break;

      default:
        console.warn("Unknown timeline route", route);
        break;
    }
  }

  const texts: TimelineTexts = {
    title: Lang.timeline.title,
    subtitle: Lang.timeline.subtitle,
    searchPlaceholder: Lang.timeline.searchPlaceholder,
    compactViewTitle: Lang.timeline.compactViewTitle,
    filtersButtonTitle: Lang.timeline.filtersButtonTitle,
    uncategorizedLabel: Lang.categoryReview.openWithCount,
    importTransactionsLabel: Lang.timeline.importOfx,
    exportTransactionsLabel: Lang.timeline.exportTransactionsLabel,
    statisticsLabel: Lang.timeline.statisticsLabel,
    clearHistoryLabel: Lang.timeline.clearHistoryLabel,
    summaryIncomeLabel: Lang.timeline.summaryIncomeLabel,
    summaryExpenseLabel: Lang.timeline.summaryExpenseLabel,
    // The value is the accumulated account balance, not income minus expenses.
    summaryBalanceLabel: Lang.timeline.balance,
    filtersTitle: Lang.timeline.filtersTitle,
    filtersTimeLabel: Lang.timeline.filtersTimeLabel,
    filtersAccountLabel: Lang.registry.account,
    filtersSinceLabel: Lang.timeline.filtersSinceLabel,
    filtersUntilLabel: Lang.timeline.filtersUntilLabel,
    filtersCategoriesLabel: Lang.timeline.filtersCategoriesLabel,
    filtersTagsLabel: Lang.timeline.filtersTagsLabel,
    timeModeMonthLabel: Lang.timeline.timeModeMonthLabel,
    timeModeRangeLabel: Lang.timeline.timeModeRangeLabel,
    timeModeLastDaysLabel: Lang.timeline.timeModeLastDaysLabel,
    timeModeLastRecordsLabel: Lang.timeline.timeModeLastRecordsLabel,
    timePreset30DaysLabel: Lang.timeline.timePreset30DaysLabel,
    timePreset90DaysLabel: Lang.timeline.timePreset90DaysLabel,
    timePreset180DaysLabel: Lang.timeline.timePreset180DaysLabel,
    recordsLimitLabel: Lang.timeline.recordsLimitLabel,
    recordsLimitPlaceholder: Lang.timeline.recordsLimitPlaceholder,
    recordsLimitWarning: Lang.timeline.recordsLimitWarning,
    lastDaysLabel: Lang.timeline.lastDaysLabel,
    lastRecordsLabel: Lang.timeline.lastRecordsLabel,
    selectAccountPlaceholder: Lang.timeline.selectAccountPlaceholder,
    selectDatePlaceholder: Lang.timeline.selectDatePlaceholder,
    selectCategoriesPlaceholder: Lang.timeline.selectCategoriesPlaceholder,
    selectTagsPlaceholder: Lang.timeline.selectTagsPlaceholder,
    clearFiltersLabel: Lang.timeline.clearFiltersLabel,
    applyFiltersLabel: Lang.timeline.applyFiltersLabel,
  };

  const filterMonthPeriod = getServices().timeline.period.getMonthPeriod(filterMonth);

  return {
    navigate: handleNavigation,
    texts,
    locale,
    isCompact,
    toggleCompact: () => setIsCompact((value) => !value),
    hasActiveFilters,
    isTimeRangeFilterActive,
    monthKey: routeState.month.key,
    monthLabel: new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(routeState.period?.start || new Date()),
    monthRange: (() => {
      switch (routeState.timeMode) {
        case "range":
          return routeState.period
            ? `${routeState.period.start.toLocaleDateString(locale)} - ${routeState.period.end.toLocaleDateString(locale)}`
            : "";
        case "last-days":
          return texts.lastDaysLabel(routeState.lastDays || 30);
        case "last-records":
          return texts.lastRecordsLabel(routeState.recordLimit || 500);
        case "month":
        default:
          return routeState.period
            ? `${routeState.period.start.toLocaleDateString(locale)} - ${routeState.period.end.toLocaleDateString(locale)}`
            : "";
      }
    })(),
    goToPreviousMonth: () => updateMonth(routeState.month.minusOneMonth()),
    goToNextMonth: () => updateMonth(routeState.month.plusOneMonth()),
    isSearchOpen,
    toggleSearch: () => setIsSearchOpen((value) => !value),
    timelineData,
    summary: totals && { ...totals, balance },
    // Of a period with entries missing the sums are wrong, and zero most of all. A search shows what it found
    areTotalsMissing: history.status === "offline" || history.status === "failed"
      || (history.status === "partial" && !!totals && totals.income === 0 && totals.expense === 0),
    balanceStatus,
    isLoading,
    history,
    searchHistory: () => setChoice({ request, useServer: true, attempt: attempt + 1 }),
    cancelHistorySearch: () => setChoice({ request, useServer: false, attempt: attempt + 1 }),
    searchText,
    setSearchText,
    isFilterModalOpen,
    closeFilters,
    filterAccounts,
    setFilterAccounts,
    timeFilterMode,
    setTimeFilterMode,
    filterMonthLabel: new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(filterMonthPeriod.start),
    filterMonthRange: `${filterMonthPeriod.start.toLocaleDateString(locale)} - ${filterMonthPeriod.end.toLocaleDateString(locale)}`,
    goToPreviousFilterMonth: () => setFilterMonth((value) => value.minusOneMonth()),
    goToNextFilterMonth: () => setFilterMonth((value) => value.plusOneMonth()),
    filterSince,
    setFilterSince,
    filterUntil,
    setFilterUntil,
    filterLastDays,
    setFilterLastDays,
    filterRecordLimit,
    setFilterRecordLimit,
    shouldShowRecordLimitWarning: parsePositiveInteger(filterRecordLimit) !== undefined && Number.parseInt(filterRecordLimit, 10) > RECORD_WARNING_THRESHOLD,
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
  };
}
