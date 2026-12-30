import { useState } from "react";

import { Button } from "@components/ui/button";
import { DescriptionField } from "@components/ui/description-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@components/ui/dialog";
import { Input } from "@components/ui/input";
import { Label } from "@components/ui/label";
import { PriceInput } from "@components/ui/price-input";
import { SelectList, SelectListOption } from "@components/ui/select-list";
import { Switch } from "@components/ui/switch";

export interface InvoicePaymentForm {
  accountId: string;
  /** YYYY-MM-DD */
  date: string;
  amount: number;
}

/** Every action resolves true when it was saved, and explains the failure otherwise. */
export interface InvoiceActionsViewModel {
  /** False while the invoice is not completely known. */
  canChange: boolean;
  isSaving: boolean;
  /** Suggested when closing. */
  initialTotal: number;
  /** The payment made, or the one suggested. */
  initialPayment: InvoicePaymentForm;
  accounts: SelectListOption[];
  close: (total: number, payment?: InvoicePaymentForm) => Promise<boolean>;
  pay: (payment: InvoicePaymentForm) => Promise<boolean>;
  changePayment: (payment: InvoicePaymentForm) => Promise<boolean>;
  undoPayment: () => Promise<boolean>;
  reopen: () => Promise<boolean>;
}

interface InvoiceActionsProps {
  model: InvoiceActionsViewModel;
  state: "open" | "closed" | "paid";
  total: number;
  /** Entries and what came from the previous invoice. */
  knownTotal: number;
  formatCurrency: (value: number) => string;
}

type Action = "close" | "changeTotal" | "pay" | "changePayment" | "reopen" | "undoPayment";

export function InvoiceActions({ model, state, total, knownTotal, formatCurrency }: InvoiceActionsProps) {
  const [action, setAction] = useState<Action | null>(null);
  const texts = Lang.invoices;
  const actions: Action[] = {
    open: ["close"] as Action[],
    // A credit has nothing to be paid: it goes to the next invoice
    closed: [...(total < 0 ? [] : ["pay"]), "changeTotal", "reopen"] as Action[],
    paid: ["changePayment", "changeTotal", "undoPayment"] as Action[],
  }[state];

  return (
    <>
      <div className="flex flex-wrap gap-2">
        {actions.map((name, index) => (
          <Button
            key={name}
            type="button"
            size="sm"
            variant={index === 0 && state !== "paid" ? "default" : "outline"}
            disabled={!model.canChange || model.isSaving}
            onClick={() => setAction(name)}
          >
            {texts[name]}
          </Button>
        ))}
      </div>

      <Dialog open={action !== null} onOpenChange={(open) => !open && setAction(null)}>
        {/* Paying at once adds three fields: on a short screen the window scrolls */}
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
          {action && (
            <InvoiceActionForm
              key={action}
              action={action}
              model={model}
              isPaid={state === "paid"}
              total={total}
              knownTotal={knownTotal}
              formatCurrency={formatCurrency}
              onClose={() => setAction(null)}
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function InvoiceActionForm({ action, model, isPaid, total, knownTotal, formatCurrency, onClose }: Omit<InvoiceActionsProps, "state"> & {
  action: Action;
  isPaid: boolean;
  onClose: () => void;
}) {
  const texts = Lang.invoices;
  const hasTotal = action === "close" || action === "changeTotal";
  const [newTotal, setNewTotal] = useState(action === "close" ? model.initialTotal : total);
  const [payNow, setPayNow] = useState(false);
  const [payment, setPayment] = useState(model.initialPayment);
  const hasPayment = action === "pay" || action === "changePayment" || (action === "close" && payNow);
  const difference = Math.round((newTotal - knownTotal) * 100) / 100;
  const remaining = Math.round(((hasTotal ? newTotal : total) - payment.amount) * 100) / 100;
  const isValid = !hasPayment || (payment.amount > 0 && !!payment.accountId && !!payment.date);

  const hints: Record<Action, string> = {
    close: texts.closeHint,
    changeTotal: isPaid ? texts.paidTotalHint : texts.closeHint,
    pay: texts.payHint,
    changePayment: texts.payHint,
    reopen: texts.reopenHint,
    undoPayment: texts.undoHint,
  };

  const submit = async () => {
    const saved = await {
      close: () => model.close(newTotal, hasPayment ? payment : undefined),
      changeTotal: () => model.close(newTotal),
      pay: () => model.pay(payment),
      changePayment: () => model.changePayment(payment),
      reopen: model.reopen,
      undoPayment: model.undoPayment,
    }[action]();
    if (saved) onClose();
  };

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (isValid && !model.isSaving) void submit();
      }}
    >
      <DialogHeader>
        <DialogTitle>{texts[action]}</DialogTitle>
        <DialogDescription>{hints[action]}</DialogDescription>
      </DialogHeader>

      {hasTotal && (
        <DescriptionField label={texts.totalLabel}>
          <PriceInput aria-label={texts.totalLabel} value={newTotal} onChange={setNewTotal} />
          <p className="mt-2 text-sm text-muted-foreground" aria-live="polite">
            {texts.registered(formatCurrency(knownTotal))}
            {difference !== 0 && (
              <> • {difference > 0 ? texts.missingTitle : texts.excessTitle}: {formatCurrency(Math.abs(difference))}</>
            )}
          </p>
        </DescriptionField>
      )}

      {action === "close" && (
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor="invoice-pay-now">{texts.payNow}</Label>
          <Switch
            id="invoice-pay-now"
            checked={payNow}
            onCheckedChange={(checked) => {
              setPayNow(checked);
              if (checked) setPayment({ ...payment, amount: Math.max(newTotal, 0) });
            }}
          />
        </div>
      )}

      {hasPayment && (
        <>
          <DescriptionField label={texts.amountPaid}>
            <PriceInput
              aria-label={texts.amountPaid}
              value={payment.amount}
              onChange={(amount) => setPayment({ ...payment, amount })}
            />
            {remaining !== 0 && (
              <p className="mt-2 text-sm text-muted-foreground" aria-live="polite">
                {remaining > 0 ? texts.remaining(formatCurrency(remaining)) : texts.paidInExcess(formatCurrency(-remaining))}
              </p>
            )}
          </DescriptionField>
          <DescriptionField label={texts.accountLabel}>
            <SelectList
              options={model.accounts}
              value={payment.accountId}
              onChange={(value) => setPayment({ ...payment, accountId: String(value) })}
              placeholder={Lang.registry.account}
            />
          </DescriptionField>
          <DescriptionField label={texts.dateLabel}>
            <Input
              type="date"
              aria-label={texts.dateLabel}
              value={payment.date}
              onChange={(event) => setPayment({ ...payment, date: event.target.value })}
            />
          </DescriptionField>
        </>
      )}

      <DialogFooter className="gap-2">
        <Button type="button" variant="outline" onClick={onClose}>{Lang.commons.cancel}</Button>
        <Button type="submit" disabled={!isValid || model.isSaving}>{texts[action]}</Button>
      </DialogFooter>
    </form>
  );
}
