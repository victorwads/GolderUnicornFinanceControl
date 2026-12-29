import { useRef, useState } from "react";

import type { InvoiceActionsViewModel, InvoicePaymentForm } from "@layouts/transactions/InvoiceActions";
import { toast } from "@hooks/use-toast";
import { buildAccountOptions } from "@pages/accounts/accountOptions";
import getRepositories from "@repositories";
import { getServices, type InvoiceSummary } from "@services";
import { parseLocalDate, toDateInputValue } from "@utils/LocalDate";

function parsePayment({ accountId, date: text }: InvoicePaymentForm) {
  const date = parseLocalDate(text);
  if (!accountId || !date) throw new Error("Invalid payment");
  return { accountId, date };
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
  return {
    canChange: !!summary,
    isSaving,
    // A reopened invoice remembers the total informed before
    initialTotal: summary?.invoice?.value || summary?.entriesTotal || 0,
    initialPayment: { accountId: card?.accountId ?? "", date: toDateInputValue(new Date()) },
    accounts: summary ? buildAccountOptions() : [],
    close: (total, payment) => run(async ({ cardId, month }) => (
      invoices.close(cardId, month, total, payment && parsePayment(payment))
    )),
    pay: (payment) => run(async ({ cardId, month }) => invoices.pay(cardId, month, parsePayment(payment))),
    undoPayment: () => run(({ cardId, month }) => invoices.undoPayment(cardId, month)),
    reopen: () => run(({ cardId, month }) => invoices.reopen(cardId, month)),
  };
}
