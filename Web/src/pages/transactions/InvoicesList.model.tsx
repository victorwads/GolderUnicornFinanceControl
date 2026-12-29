import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";

import getRepositories, { waitUntilReady } from "@repositories";
import { CreditCard, CreditCardRegistry, getInvoiceDates, RegistryType, toSignedValue } from "@models";
import { retryWhileMissing } from "@pages/core/retryWhileMissing";
import { buildTimelineReturnPath, isTimelineDetailPath } from "@pages/core/timelineDetailNavigation";
import { getCurrentInvoiceMonth, getServices, sumBalances, type InvoiceSummary } from "@services";
import { Month } from "@utils/FinancialMonthPeriod";
import {
  Invoice,
  InvoicesListRoute,
  InvoicesListViewModel,
  ToMoreRoute,
  Transaction,
} from "@layouts/transactions/InvoicesList";
import type { HistoryState } from "@components/HistoryNotice";

import { useEntrySelection } from "./useEntrySelection";
import { useInvoiceActions } from "./useInvoiceActions";

type FilterView = "all" | "recurring" | "installments" | "single";

const MONTHS = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];

function toMonthValue(year: number, month: number) {
  return `${year}-${String(month).padStart(2, "0")}`;
}

function toInvoiceRouteValue(monthValue: string) {
  return monthValue.replace("-", "");
}

function parseInvoiceRouteValue(selected?: string) {
  if (!selected || !/^\d{6}$/.test(selected)) return undefined;
  return `${selected.slice(0, 4)}-${selected.slice(4, 6)}`;
}

function formatMonthLabel(value: string) {
  const [year, month] = value.split("-").map(Number);
  return `${MONTHS[month - 1]}/${String(year).slice(2)}`;
}

function formatDate(date: Date) {
  return date.toLocaleDateString(CurrentLangInfo.short, {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

const EMPTY_INVOICE = {
  isKnown: false, closeDate: "", dueDate: "", isCurrent: false, state: "open" as const, suggestClose: false,
  totalAmount: 0, remaining: 0, carriedOver: 0, knownTotal: 0, difference: 0, duplicates: [], transactions: [],
};

function toVisualInvoice(summary: InvoiceSummary, isKnown: boolean, card: CreditCard, transactions: Transaction[]): Invoice {
  const { month, state, total, entriesTotal, carriedOver, paidAmount, difference, invoice, duplicates } = summary;
  const current = getCurrentInvoiceMonth(card);
  const { closing: closeDate, due } = getInvoiceDates(card, month);
  const dates = {
    monthYear: toMonthValue(month.year, month.month),
    closeDate: formatDate(closeDate),
    dueDate: formatDate(due),
    isCurrent: current.year === month.year && current.month === month.month,
  };
  // Without the whole month neither the state nor any amount can be trusted
  if (!isKnown) return { ...EMPTY_INVOICE, ...dates, transactions };
  return {
    ...dates,
    isKnown,
    state,
    suggestClose: state === "open" && closeDate <= new Date(),
    payment: state !== "paid" ? undefined : {
      account: getRepositories().accounts.getLocalById(invoice?.paymentAccountId)?.name ?? "",
      date: formatDate(invoice!.paymentDate!),
      amount: paidAmount,
    },
    remaining: state === "paid" ? sumBalances([total, -paidAmount]) : 0,
    totalAmount: total,
    carriedOver,
    knownTotal: sumBalances([entriesTotal, carriedOver]),
    difference,
    duplicates: duplicates.map(({ id, value, paid }) => ({ id, total: value, isPaid: paid })),
    transactions,
  };
}

function mapRegistryToTransaction(registry: CreditCardRegistry, onClick?: () => void): Transaction {
  const repositories = getRepositories();
  const category = registry.categoryId ? repositories.categories.getLocalById(registry.categoryId) : undefined;
  const accountName = repositories.creditCards.getLocalById(registry.cardId)?.name || "";

  return {
    id: registry.id,
    title: registry.description,
    category: category?.name || "Sem categoria",
    amount: Math.abs(registry.value),
    date: formatDate(registry.date),
    type: toSignedValue(registry) > 0 ? "income" : "expense",
    transactionType: registry.type === RegistryType.CREDIT_RECURRENT ? "recurring" : "credit",
    tags: registry.tags || [],
    account: accountName,
    installmentInfo: registry.installment && `${registry.installment.number}/${registry.installment.total}`,
    categoryIconName: category?.icon,
    categoryColor: category?.color,
    onClick,
  };
}

export function useInvoicesListModel(): InvoicesListViewModel {
  const router = useNavigate();
  const { cardId, selected } = useParams<{ cardId?: string; selected?: string }>();

  const [filterView, setFilterView] = useState<FilterView>("all");
  const [selectedMonth, setSelectedMonthState] = useState(() => parseInvoiceRouteValue(selected) || toMonthValue(new Date().getFullYear(), new Date().getMonth() + 1));
  const [creditCardName, setCreditCardName] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [history, setHistory] = useState<HistoryState>({ status: "complete" });
  const [attempt, setAttempt] = useState(0);
  const [currentInvoice, setCurrentInvoice] = useState<Invoice>({ ...EMPTY_INVOICE, monthYear: selectedMonth });
  /** The invoice on the screen, null while it is not completely known. */
  const [summary, setSummary] = useState<InvoiceSummary | null>(null);
  const actions = useInvoiceActions(summary);
  const selection = useEntrySelection(summary);

  // The invoice on the screen stays there until the new one is ready
  useEffect(() => {
    let active = true;
    let dispose: Array<() => void> = [];
    let restart = () => {};
    const retry = retryWhileMissing(() => restart());
    setIsLoading(true);
    setSummary(null);

    const fail = (error: unknown) => {
      console.error("Could not load the invoice", error);
      if (!active) return;
      setHistory({ status: navigator.onLine === false ? "offline" : "failed" });
      setIsLoading(false);
      retry.setMissing(true);
    };

    waitUntilReady("accounts", "banks", "creditCards", "categories").then(() => {
      if (!active) return;
      const repositories = getRepositories();
      const card = repositories.creditCards.getLocalById(cardId);
      const today = new Date();
      const { year, month } = card ? getCurrentInvoiceMonth(card) : { year: today.getFullYear(), month: today.getMonth() + 1 };
      const monthValue = parseInvoiceRouteValue(selected) || toMonthValue(year, month);
      setSelectedMonthState(monthValue);
      setCreditCardName(card?.name || "Cartão");
      if (!card) {
        setCurrentInvoice({ ...EMPTY_INVOICE, monthYear: monthValue });
        setHistory({ status: navigator.onLine === false ? "offline" : "failed" });
        setIsLoading(false);
        // It may not be on this device yet
        dispose = [repositories.creditCards.addUpdatedEventListenner(() => {
          if (repositories.creditCards.getLocalById(cardId)) setAttempt((value) => value + 1);
        })];
        return;
      }

      const [invoiceYear, invoiceMonth] = monthValue.split("-").map(Number);
      const watch = () => getServices().invoices.watchMonth({ year: invoiceYear, month: invoiceMonth }, (invoices) => {
        const invoice = invoices.get(card.id);
        const transactions = [...invoice.entries]
          .sort((left, right) => right.date.getTime() - left.date.getTime())
          .map((registry) => mapRegistryToTransaction(
            registry,
            () => router(`/creditcards/${card.id}/invoices/${toInvoiceRouteValue(monthValue)}/entry/credit/${registry.id}`),
          ));
        setCurrentInvoice(toVisualInvoice(invoice, invoices.complete, repositories.creditCards.getLocalById(card.id) ?? card, transactions));
        setSummary(invoices.complete ? invoice : null);
        setHistory({ status: invoices.complete ? "complete" : navigator.onLine === false ? "offline" : "failed" });
        setIsLoading(false);
        retry.setMissing(!invoices.complete);
      }, fail);

      let stop = watch();
      restart = () => {
        stop();
        stop = watch();
      };
      dispose = [
        () => stop(),
        repositories.creditCards.addUpdatedEventListenner(() => restart()),
        repositories.categories.addUpdatedEventListenner(() => restart()),
      ];
    }).catch(fail);

    return () => {
      active = false;
      retry.stop();
      dispose.forEach((unsubscribe) => unsubscribe());
    };
  }, [attempt, cardId, router, selected]);

  const monthNavigator = useMemo(() => {
    const [year, month] = selectedMonth.split("-").map(Number);
    const currentMonth = new Month(year, month);
    const previousMonth = currentMonth.minusOneMonth();
    const nextMonth = currentMonth.plusOneMonth();

    return {
      label: formatMonthLabel(selectedMonth),
      // TODO: derive the invoice cycle range from the card closing day instead of using the calendar month.
      rangeLabel: "",
      previousValue: toMonthValue(previousMonth.year, previousMonth.month),
      nextValue: toMonthValue(nextMonth.year, nextMonth.month),
    };
  }, [selectedMonth]);

  const filteredTransactions = useMemo(() => {
    switch (filterView) {
      case "recurring":
        return currentInvoice.transactions.filter((transaction) => transaction.transactionType === "recurring");
      case "installments":
        return currentInvoice.transactions.filter((transaction) => Boolean(transaction.installmentInfo));
      case "single":
        return currentInvoice.transactions.filter((transaction) => transaction.transactionType !== "recurring" && !transaction.installmentInfo);
      default:
        return currentInvoice.transactions;
    }
  }, [currentInvoice.transactions, filterView]);

  const groupedTransactions = useMemo(() => {
    if (filterView !== "all") return null;

    return {
      recurring: currentInvoice.transactions.filter((transaction) => transaction.transactionType === "recurring"),
      installments: currentInvoice.transactions.filter((transaction) => Boolean(transaction.installmentInfo)),
      single: currentInvoice.transactions.filter((transaction) => transaction.transactionType !== "recurring" && !transaction.installmentInfo),
    };
  }, [currentInvoice.transactions, filterView]);

  function setSelectedMonth(month: string) {
    if (!cardId) return;
    router(`/creditcards/${cardId}/invoices/${toInvoiceRouteValue(month)}`);
  }

  function navigate(route: InvoicesListRoute) {
    switch (true) {
      case route instanceof ToMoreRoute:
        if (isTimelineDetailPath(location.pathname)) {
          router(buildTimelineReturnPath(location.search));
          return;
        }
        router("/creditcards");
        return;

      default:
        console.warn("Unknown route type", route);
    }
  }

  return {
    navigate,
    creditCardName,
    filterView,
    setFilterView,
    monthLabel: monthNavigator.label,
    monthRange: monthNavigator.rangeLabel,
    currentInvoice,
    filteredTransactions,
    groupedTransactions,
    goToPreviousMonth: () => setSelectedMonth(monthNavigator.previousValue),
    goToNextMonth: () => setSelectedMonth(monthNavigator.nextValue),
    isLoading,
    history,
    retry: () => setAttempt((value) => value + 1),
    actions,
    selection,
  };
}
