import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";

import { addSpending, breakDown, emptySpending, entriesMonthSource, type BreakdownItem, type MonthResult } from "@features/spending";
import { TimelineParam } from "@features/tabs/timeline/TimelineScreen.model";
import {
  SpendingItem, SpendingRoute, SpendingViewModel, ToCategoryRoute, ToMoreRoute,
} from "@layouts/spending/Spending";
import type { Category } from "@models";
import getRepositories, { waitUntilReady } from "@repositories";
import { getServices } from "@services";
import { retryWhileMissing } from "@pages/core/retryWhileMissing";
import FinancialMonthPeriod, { Month, type MonthKey } from "@utils/FinancialMonthPeriod";
import { toDateInputValue } from "@utils/LocalDate";

type View = SpendingViewModel["view"];

const FALLBACK_COLOR = "#64748b";

/** The repositories may not be there yet when the address is opened directly. */
function getPeriod(): FinancialMonthPeriod {
  try {
    return getServices().timeline.period;
  } catch {
    return new FinancialMonthPeriod();
  }
}

/** Months of a year up to the current one; later ones have nothing spent yet. */
function monthsOfYear(year: number, current: Month): MonthKey[] {
  return Array.from({ length: 12 }, (_, index) => `${year}-${String(index + 1).padStart(2, "0")}` as MonthKey)
    .filter((key) => key <= current.key);
}

function toItem(item: BreakdownItem, categories: Map<string, Category>): SpendingItem {
  const category = categories.get(item.category?.id ?? "");
  const parent = categories.get(category?.parentId ?? "");
  const name = item.kind === "uncategorized" ? Lang.spending.uncategorized
    : item.kind === "deleted" ? Lang.spending.deletedCategory
    : item.kind === "direct" ? Lang.spending.direct(item.category!.name)
    : item.category!.name;
  return {
    id: item.id,
    kind: item.kind,
    name,
    iconName: category?.icon || parent?.icon || "question",
    color: category?.color || parent?.color || FALLBACK_COLOR,
    value: item.cents / 100,
    percent: item.percent,
    categoryIds: item.categoryIds,
    children: item.children.map((child) => toItem(child, categories)),
  };
}

export function useSpendingModel(): SpendingViewModel {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const view: View = searchParams.get("view") === "year" ? "year" : "month";
  const period = getPeriod();
  const currentMonth = period.getMonthForDate(new Date());
  const month = Month.fromKey((searchParams.get("month") || currentMonth.key) as MonthKey);
  const year = Number(searchParams.get("year")) || currentMonth.year;

  const [result, setResult] = useState<(MonthResult & { key: string; categories: Category[] }) | null>(null);
  const [status, setStatus] = useState<SpendingViewModel["status"]>("loading");
  const [isOffline, setIsOffline] = useState(navigator.onLine === false);
  useEffect(() => {
    const update = () => setIsOffline(navigator.onLine === false);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  /** Answers for a period that is no longer on the screen are dropped. */
  const request = useRef(0);
  const key = view === "month" ? month.key : String(year);

  /**
   * @param isRetry leaves on the screen what is already there.
   * @returns whether part of the period could not be read.
   */
  const load = useCallback(async (isRetry = false): Promise<boolean> => {
    const current = ++request.current;
    if (!isRetry) setStatus("loading");
    try {
      // Never the whole collections of entries: each month reads its own
      await waitUntilReady("categories");
      const source = entriesMonthSource(getRepositories(), getPeriod());
      const months = view === "month" ? [key as MonthKey] : monthsOfYear(Number(key), getPeriod().getMonthForDate(new Date()));
      let total: MonthResult = { spending: emptySpending(), complete: true, missing: false };
      // One month at a time: later each one comes from its saved consolidation
      for (const monthKey of months) {
        const next = await source.getMonth(monthKey);
        if (request.current !== current) return false;
        total = {
          spending: addSpending(total.spending, next.spending),
          complete: total.complete && next.complete,
          missing: total.missing || next.missing,
        };
      }
      if (request.current !== current) return false;
      setResult({ ...total, key, categories: getRepositories().categories.getCache() });
      setStatus("ready");
      return total.missing;
    } catch (error) {
      console.error("Could not add up the spending", error);
      if (request.current === current) setStatus("error");
      return request.current === current;
    }
  }, [key, view]);

  useEffect(() => {
    if (view === "month") {
      const read = (isRetry: boolean) => load(isRetry).then((missing) => retry.setMissing(missing));
      const retry = retryWhileMissing(() => { read(true); });
      read(false);
      return retry.stop;
    }
    // A year means reading many months: only when the person asks, and never again by itself
    request.current++;
    setStatus("askYear");
  }, [key, load, view]);

  const show = (next: { view?: View; month?: string; year?: number }) => {
    const params = new URLSearchParams(searchParams);
    if (next.view) params.set("view", next.view);
    if (next.month) params.set("month", next.month);
    if (next.year) params.set("year", String(next.year));
    setSearchParams(params, { replace: true });
  };

  const shown = result?.key === key && status === "ready" ? result : undefined;
  const categories = new Map((shown?.categories ?? []).map((category) => [category.id, category]));
  const items = shown
    ? breakDown(shown.spending.expenses, shown.categories).map((item) => toItem(item, categories))
    : [];

  function openCategory(item: SpendingItem) {
    // Entries without an active category are fixed in the review screen
    if (item.kind === "uncategorized" || item.kind === "deleted") {
      navigate("/timeline/uncategorized");
      return;
    }
    const params = new URLSearchParams({ [TimelineParam.CATEGORY]: item.categoryIds.join(",") });
    if (view === "month") params.set(TimelineParam.MONTH, month.key);
    else {
      params.set(TimelineParam.TIME_MODE, "range");
      params.set(TimelineParam.FROM, toDateInputValue(period.getMonthPeriod(new Month(year, 1)).start));
      params.set(TimelineParam.TO, toDateInputValue(period.getMonthPeriod(new Month(year, 12)).end));
    }
    navigate(`/timeline?${params}`);
  }

  const range = view === "month" ? period.getMonthPeriod(month)
    : { start: period.getMonthPeriod(new Month(year, 1)).start, end: period.getMonthPeriod(new Month(year, 12)).end };
  const toLocal = (date: Date) => date.toLocaleDateString(CurrentLangInfo.short);

  return {
    navigate: (route: SpendingRoute) => {
      if (route instanceof ToMoreRoute) navigate("/settings");
      else if (route instanceof ToCategoryRoute) openCategory(route.item);
    },
    view,
    setView: (next) => show({ view: next }),
    periodLabel: view === "month" ? month.localeName : String(year),
    periodRange: `${toLocal(range.start)} – ${toLocal(range.end)}`,
    previous: () => show(view === "month" ? { month: month.minusOneMonth().key } : { year: year - 1 }),
    next: () => show(view === "month" ? { month: month.plusOneMonth().key } : { year: year + 1 }),
    // Before the effect runs, the status may still belong to the other view
    status: status === "ready" && !shown ? "loading" : status,
    summary: shown && {
      spent: Object.values(shown.spending.expenses).reduce((sum, cents) => sum + cents, 0) / 100,
      income: shown.spending.income / 100,
      unpaidExpense: shown.spending.unpaidExpense / 100,
      unpaidIncome: shown.spending.unpaidIncome / 100,
    },
    items,
    isOffline,
    isIncomplete: !!shown && !shown.complete,
    areTotalsMissing: !!shown?.missing,
    calculateYear: () => { load(); },
    retry: () => { load(); },
  };
}
