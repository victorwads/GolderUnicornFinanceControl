import { useRef, useState } from "react";

import type { InvoiceActionsViewModel, InvoicePaymentForm } from "@layouts/transactions/InvoiceActions";
import { toast } from "@hooks/use-toast";
import { buildAccountOptions } from "@pages/accounts/accountOptions";
import getRepositories from "@repositories";
import { getServices, sumBalances, type InvoiceSummary } from "@services";
import { resolveEditedDate, toDateInputValue } from "@utils/LocalDate";

/** Keeps the time of the payment while its day is the same, so that saving without changes writes nothing. */
function parsePayment({ accountId, date: text, amount }: InvoicePaymentForm, current?: Date) {
  const date = resolveEditedDate(text, current);
  if (!accountId || !date) throw new Error("Invalid payment");
  return { accountId, date, amount };
}

/** Changes of the invoice on the screen. The rules are in InvoiceService. */
export function useInvoiceActions(summary: InvoiceSummary | null): InvoiceActionsViewModel {
  const [isSaving, setIsSaving] = useState(false);
  const saving = useRef(false);

  const run = async (save: (invoice: InvoiceSummary) => Promise<void>): Promise<boolean> => {
    if (!summary || saving.current) return false;
    saving.current = true;
    setIsSaving(true);
    try {
      await save(summary);
      return true;
    } catch (error) {
      console.error("Could not change the invoice", error);
      toast({ variant: "destructive", title: Lang.formSave.errorTitle, description: Lang.invoices.changeError });
      return false;
    } finally {
      saving.current = false;
      setIsSaving(false);
    }
  };

  const card = summary ? getRepositories().creditCards.getLocalById(summary.cardId) : undefined;
  const { invoices } = getServices();
  const knownTotal = summary ? sumBalances([summary.entriesTotal, summary.carriedOver]) : 0;
  const paid = summary?.state === "paid" ? summary.invoice : undefined;
  return {
    canChange: !!summary,
    isSaving,
    // A reopened invoice remembers the total informed before
    initialTotal: summary?.invoice?.value || knownTotal,
    initialPayment: {
      accountId: paid?.paymentAccountId ?? card?.accountId ?? "",
      date: toDateInputValue(paid?.paymentDate ?? new Date()),
      amount: paid ? summary!.paidAmount : Math.max(summary?.total ?? 0, 0),
    },
    accounts: summary ? buildAccountOptions([paid?.paymentAccountId]) : [],
    close: (total, payment) => run(async ({ cardId, month }) => (
      invoices.close(cardId, month, total, payment && parsePayment(payment))
    )),
    pay: (payment) => run(async ({ cardId, month }) => invoices.pay(cardId, month, parsePayment(payment))),
    changePayment: (payment) => run(async ({ cardId, month, invoice }) => (
      invoices.changePayment(cardId, month, parsePayment(payment, invoice?.paymentDate))
    )),
    undoPayment: () => run(({ cardId, month }) => invoices.undoPayment(cardId, month)),
    reopen: () => run(({ cardId, month }) => invoices.reopen(cardId, month)),
  };
}
