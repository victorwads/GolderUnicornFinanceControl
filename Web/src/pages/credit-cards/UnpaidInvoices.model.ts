import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";

import routes from "@features/navigate";
import type { UnpaidInvoicesViewModel } from "@layouts/credit-cards/UnpaidInvoices";
import type { HistoryState } from "@components/HistoryNotice";
import { getInvoiceDates } from "@models";
import getRepositories, { waitUntilReady } from "@repositories";
import { getServices, type InvoiceMonth, type InvoiceSummary } from "@services";

/** From the next month back. Older ones are only read when asked. */
const FIRST_OFFSET = 1;
const MONTHS_PER_PAGE = 6;

const toRouteValue = ({ year, month }: InvoiceMonth) => `${year}${String(month).padStart(2, "0")}`;

function getMonths(count: number, today: Date): InvoiceMonth[] {
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(today.getFullYear(), today.getMonth() + FIRST_OFFSET - index, 1);
    return { year: date.getFullYear(), month: date.getMonth() + 1 };
  });
}

export function useUnpaidInvoicesModel(): UnpaidInvoicesViewModel {
  const navigate = useNavigate();
  const [invoices, setInvoices] = useState<InvoiceSummary[] | null>(null);
  const [monthCount, setMonthCount] = useState(MONTHS_PER_PAGE);
  const [attempt, setAttempt] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [history, setHistory] = useState<HistoryState>({ status: "complete" });

  useEffect(() => {
    let active = true;
    let dispose: (() => void) | undefined;
    let run = 0;

    const load = async () => {
      const current = ++run;
      setIsLoading(true);
      try {
        await waitUntilReady("creditCards");
        const cardIds = getRepositories().creditCards.getCache().map(({ id }) => id);
        const result = await getServices().invoices.loadUnpaid(cardIds, getMonths(monthCount, new Date()));
        if (!active || current !== run) return;
        setInvoices(result.invoices);
        setHistory({ status: result.complete ? "complete" : navigator.onLine === false ? "offline" : "failed" });
      } catch (error) {
        console.error("Could not load the unpaid invoices", error);
        if (active && current === run) setHistory({ status: navigator.onLine === false ? "offline" : "failed" });
      } finally {
        if (active && current === run) setIsLoading(false);
      }
    };

    load().then(() => {
      if (active) dispose = getRepositories().creditCardsInvoices.addUpdatedEventListenner(load);
    });
    return () => {
      active = false;
      dispose?.();
    };
  }, [attempt, monthCount]);

  const locale = CurrentLangInfo.short;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return {
    invoices: invoices && invoices.map((summary) => {
      const card = getRepositories().creditCards.getLocalById(summary.cardId);
      const dueDate = getInvoiceDates(card ?? { closingDay: 1, dueDay: 1 }, summary.month).due;
      return { summary, card, dueDate };
    })
      .sort((a, b) => a.dueDate.getTime() - b.dueDate.getTime())
      .map(({ summary: { cardId, month, total }, card, dueDate }) => ({
        id: `${cardId}/${toRouteValue(month)}`,
        cardName: card?.name ?? "",
        month: new Date(month.year, month.month - 1, 1).toLocaleDateString(locale, { month: "long", year: "numeric" }),
        dueDate: dueDate.toLocaleDateString(locale),
        isOverdue: dueDate < today,
        total: total.toLocaleString(locale, { style: "currency", currency: "BRL" }),
      })),
    isLoading,
    history,
    open: (id) => {
      const [cardId, month] = id.split("/");
      navigate(routes.invoice(cardId, month));
    },
    showOlder: () => setMonthCount((count) => count + MONTHS_PER_PAGE),
    retry: () => setAttempt((value) => value + 1),
    goBack: () => navigate(-1),
  };
}
