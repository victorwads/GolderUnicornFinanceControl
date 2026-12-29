import { useRef, useState } from "react";

import { toast } from "@hooks/use-toast";
import type { EntrySelection } from "@layouts/transactions/InvoicesList";
import { getServices, type InvoiceSummary } from "@services";

const NONE = new Set<string>();

/** Purchases chosen to go to another invoice. They are forgotten when the invoice on the screen changes. */
export function useEntrySelection(summary: InvoiceSummary | null): EntrySelection {
  const invoiceKey = summary && `${summary.cardId} ${summary.month.year}-${summary.month.month}`;
  const [selection, setSelection] = useState<{ invoiceKey: string; ids: Set<string> } | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const saving = useRef(false);

  const isActive = !!selection && selection.invoiceKey === invoiceKey;
  // Another device may have deleted or moved some of them
  const entries = isActive ? summary!.entries.filter(({ id }) => selection.ids.has(id)) : [];

  return {
    isActive,
    isSaving,
    selected: isActive ? new Set(entries.map(({ id }) => id)) : NONE,
    hasFollowing: entries.some(({ installment }) => !!installment && installment.number < installment.total),
    start: () => { if (invoiceKey) setSelection({ invoiceKey, ids: new Set() }); },
    cancel: () => setSelection(null),
    toggle: (id) => {
      if (!isActive || saving.current) return;
      const ids = new Set(selection.ids);
      if (!ids.delete(id)) ids.add(id);
      setSelection({ ...selection, ids });
    },
    move: async (months, withFollowing) => {
      if (entries.length === 0 || saving.current) return;
      saving.current = true;
      setIsSaving(true);
      try {
        const leftBehind = await getServices().invoices.moveEntries(entries, months, withFollowing);
        setSelection(null);
        if (leftBehind.length > 0) {
          const list = leftBehind
            .map(({ description, installment, month, year }) => `${description} ${installment!.number}/${installment!.total} (${String(month).padStart(2, "0")}/${year})`)
            .join(", ");
          toast({ title: Lang.invoices.leftBehindTitle, description: Lang.invoices.leftBehind(list) });
        }
      } catch (error) {
        console.error("Could not move the purchases", error);
        toast({ variant: "destructive", title: Lang.formSave.errorTitle, description: Lang.invoices.moveError });
      } finally {
        saving.current = false;
        setIsSaving(false);
      }
    },
  };
}
