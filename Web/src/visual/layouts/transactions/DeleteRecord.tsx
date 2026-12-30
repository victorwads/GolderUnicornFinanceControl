import { useState } from "react";
import { Trash2 } from "lucide-react";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader,
  AlertDialogTitle, AlertDialogTrigger,
} from "@components/ui/alert-dialog";
import { Button } from "@components/ui/button";
import { Label } from "@components/ui/label";
import { RadioGroup, RadioGroupItem } from "@components/ui/radio-group";

/** The delete button of an edit screen, apart from saving, and the question it opens. */
export default function DeleteRecord({ model }: { model?: DeleteRecordViewModel }) {
  const [scope, setScope] = useState<DeletionScope>("one");
  if (!model) return null;

  const { kind, canUndo, dialog, isBusy, open, close, confirm, archive } = model;
  const texts = Lang.recordDeletion;
  const plan = dialog?.plan;
  const isBlocked = plan?.status === "blocked";

  return (
    <div className="border-t pt-6">
      <AlertDialog
        open={!!dialog}
        onOpenChange={(next) => {
          if (!next) return close();
          setScope("one");
          open();
        }}
      >
        <AlertDialogTrigger asChild>
          <Button type="button" variant="outline" className="w-full gap-2 text-destructive hover:text-destructive">
            <Trash2 className="h-4 w-4" aria-hidden />
            {texts.actions[kind]}
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent className="max-h-[90vh] overflow-y-auto">
          <AlertDialogHeader>
            <AlertDialogTitle>{isBlocked ? texts.blockedTitle : texts.actions[kind]}</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2" aria-live="polite">
                {dialog && !plan && !dialog.error && <p>{texts.checking}</p>}
                {plan?.status === "blocked" && (
                  <Blocked plan={plan} archiveHint={archive ? (kind === "creditCard" ? texts.archiveCardHint : texts.archiveHint) : undefined} />
                )}
                {plan?.status === "ready" && (
                  <>
                    {kind === "transfer" && <p>{texts.transferHint}</p>}
                    <p>{canUndo ? texts.undoHint : texts.permanentHint}</p>
                  </>
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>

          {plan?.status === "ready" && plan.installment && (
            <Installments plan={plan} scope={scope} onChange={setScope} />
          )}
          {dialog?.error && <p role="alert" className="text-sm text-destructive">{texts[dialog.error]}</p>}

          <AlertDialogFooter className="gap-2">
            <AlertDialogCancel disabled={isBusy}>{plan?.status === "ready" || !plan ? Lang.commons.cancel : texts.close}</AlertDialogCancel>
            {archive && <Button disabled={isBusy} onClick={archive}>{kind === "creditCard" ? texts.archiveCard : texts.archive}</Button>}
            {plan?.status === "ready" && (
              <Button variant="destructive" disabled={isBusy} onClick={() => confirm(scope)}>{texts.confirm}</Button>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function Blocked({ plan, archiveHint }: { plan: BlockedDeletion; archiveHint?: string }) {
  const texts = Lang.recordDeletion;
  return (
    <>
      <p>{texts.blocked[plan.reason]}</p>
      {plan.links && (
        <ul className="list-disc pl-5">
          {plan.links.map(({ entity, count }) => (
            <li key={entity}>{texts.links[entity](count)}</li>
          ))}
        </ul>
      )}
      {archiveHint && <p>{archiveHint}</p>}
    </>
  );
}

interface InstallmentsProps {
  plan: ReadyDeletion;
  scope: DeletionScope;
  onChange: (scope: DeletionScope) => void;
}

function Installments({ plan, scope, onChange }: InstallmentsProps) {
  const texts = Lang.recordDeletion;
  const { number, total } = plan.installment!;
  const purchase = plan.options.find((option) => option.scope === "purchase");

  return (
    <div className="space-y-3">
      <p className="text-sm font-medium" id="deletion-scope">{texts.installmentQuestion(total)}</p>
      <RadioGroup value={scope} onValueChange={(value) => onChange(value as DeletionScope)} aria-labelledby="deletion-scope">
        <div className="flex items-center space-x-2">
          <RadioGroupItem value="one" id="deletion-one" />
          <Label htmlFor="deletion-one">{texts.onlyThis(number, total)}</Label>
        </div>
        {purchase && (
          <div className="flex items-center space-x-2">
            <RadioGroupItem value="purchase" id="deletion-purchase" />
            <Label htmlFor="deletion-purchase">{texts.wholePurchase(purchase.ids.length)}</Label>
          </div>
        )}
      </RadioGroup>
      {plan.purchaseUnknown && <p className="text-sm text-muted-foreground">{texts.purchaseUnknown}</p>}
    </div>
  );
}

/** Contract of this view; whoever deletes implements it. */
export type DeletionKind = "accountEntry" | "cardEntry" | "transfer" | "recurrence" | "account" | "creditCard" | "category";

export type BlockReason =
  | "missing"
  | "unreadable"
  | "transferSide"
  | "incompleteTransfer"
  | "internalCategory"
  | "subcategories"
  | "linked"
  | "incompleteHistory"
  /** The rest of it was never downloaded and there is no connection. */
  | "notOnDevice";

/** What may be using an account, a card or a category. */
export type LinkedKind =
  | "accountTransactions"
  | "creditCardsTransactions"
  | "recurrentTransactions"
  | "creditCards"
  | "creditCardsInvoices"
  | "categories";

export interface LinkCount {
  entity: LinkedKind;
  count: number;
}

export type DeletionScope = "one" | "purchase";

export interface DeletionOption {
  scope: DeletionScope;
  ids: string[];
}

export interface BlockedDeletion {
  status: "blocked";
  reason: BlockReason;
  links?: LinkCount[];
}

export interface ReadyDeletion {
  status: "ready";
  options: DeletionOption[];
  installment?: { number: number; total: number };
  /** The other installments could not all be checked, so the purchase cannot be deleted at once. */
  purchaseUnknown?: boolean;
}

export interface DeletionDialog {
  /** Absent while what is stored is being checked. */
  plan?: BlockedDeletion | ReadyDeletion;
  error?: "changed" | "checkFailed" | "deleteFailed";
}

export interface DeleteRecordViewModel {
  kind: DeletionKind;
  /** The deletion can be undone right after. */
  canUndo: boolean;
  dialog: DeletionDialog | null;
  isBusy: boolean;
  open: () => void;
  close: () => void;
  confirm: (scope: DeletionScope) => void;
  /** Only for an account or a card that cannot be deleted because it has entries. */
  archive?: () => void;
}
