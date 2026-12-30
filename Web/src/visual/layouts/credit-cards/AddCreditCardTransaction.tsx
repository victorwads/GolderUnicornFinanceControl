import { ArrowLeft } from "lucide-react";
import { UseFormRegister, UseFormHandleSubmit, UseFormSetValue, UseFormWatch } from "react-hook-form";
import { Button } from "@components/ui/button";
import { Input } from "@components/ui/input";
import { Textarea } from "@components/ui/textarea";
import { PriceInput } from "@components/ui/price-input";
import { findOption, SelectList, SelectListOption } from "@components/ui/select-list";
import { MonthYearPicker } from "@components/ui/month-year-picker";
import { TagsInput } from "@components/ui/tags-input";
import { DescriptionField } from "@components/ui/description-field";
import CategoryField, { type CategoryFieldSuggestion } from "@layouts/transactions/CategoryField";
import { Switch } from "@components/ui/switch";
import { Label } from "@components/ui/label";
import { Card } from "@components/ui/card";
import { TransactionItem } from "@components/TransactionItem";
import DeleteRecord, { type DeleteRecordViewModel } from "@layouts/transactions/DeleteRecord";
import RecordState, { type Opening } from "@layouts/transactions/RecordState";
import EntryKindChoice from "@layouts/accounts/EntryKindChoice";

interface AddCreditCardTransactionProps {
  model: AddCreditCardTransactionViewModel;
}

export default function AddCreditCardTransaction({ model }: AddCreditCardTransactionProps) {
  const {
    navigate,
    isEdit,
    register,
    handleSubmit,
    setValue,
    watch,
    onSubmit,
    deletion,
    opening,
    kind,
    canChooseKind,
    setKind,
    cards,
    categories,
    categorySuggestion,
    installmentPreviews,
    invoicePeriod,
  } = model;

  const amount = watch("amount");
  const installments = watch("installments");
  const isInstallment = watch("isInstallment");
  const invoiceMonth = watch("invoiceMonth");
  const description = watch("description");
  const category = watch("category");
  const formatCurrency = (value: number) =>
    new Intl.NumberFormat(CurrentLangInfo.short, {
      style: "currency",
      currency: "BRL",
      minimumFractionDigits: 2,
    }).format(value);

  const cardName = cards.find((card) => card.value === watch("card"))?.label;
  const categoryName = findOption(categories, category)?.label;
  // "1x R$ 33,34 + 2x R$ 33,33" when the amount does not divide evenly
  const installmentSummary = [...new Set(installmentPreviews.map((preview) => preview.value))]
    .map((value) => `${installmentPreviews.filter((preview) => preview.value === value).length}x ${formatCurrency(value)}`)
    .join(" + ");

  if (opening) return <RecordState title={Lang.creditcards.editTransaction} opening={opening} onBack={() => navigate(new ToPreviousRoute())} />;

  return (
    <div className="min-h-screen bg-background pb-32">
      <header className="sticky top-0 z-40 border-b bg-background/95 backdrop-blur-[2px] supports-[backdrop-filter]:bg-background/80">
        <div className="flex h-14 items-center gap-4 px-4">
          <Button variant="ghost" size="icon" onClick={() => navigate(new ToPreviousRoute())}>
            <ArrowLeft className="h-5 w-5" />
          </Button>
          <h1 className="text-lg font-semibold">{isEdit ? Lang.creditcards.editTransaction : Lang.creditcards.newTransaction}</h1>
        </div>
      </header>

      <form onSubmit={handleSubmit(onSubmit)} className="p-4 space-y-6 pb-24">
        {canChooseKind && (
          <EntryKindChoice
            label={Lang.entryKind.label}
            value={kind}
            options={[{ value: "purchase", label: Lang.entryKind.purchase }, { value: "refund", label: Lang.entryKind.refund }]}
            onChange={setKind}
            hint={kind === "refund" ? Lang.entryKind.refundHint : undefined}
          />
        )}

        <DescriptionField label={Lang.creditcards.account}>
          <SelectList
            options={cards}
            value={watch("card")}
            onChange={(value) => setValue("card", value)}
            placeholder={Lang.creditcards.selectCard}
          />
        </DescriptionField>

        <DescriptionField label={Lang.entryKind.purchaseDate} htmlFor="purchase-date">
          <Input id="purchase-date" type="date" {...register("date")} />
        </DescriptionField>

        <DescriptionField label={Lang.creditcards.invoiceMonth}>
          <MonthYearPicker
            // Opens on the year of the value, which may change by itself
            key={invoiceMonth?.slice(0, 4)}
            value={invoiceMonth}
            onChange={(value) => setValue("invoiceMonth", value)}
          />
          {invoicePeriod && (
            <p className="text-sm text-muted-foreground" aria-live="polite">
              {Lang.invoices.closesOn}: {invoicePeriod.closing.toLocaleDateString(CurrentLangInfo.short)}
              {" • "}
              {Lang.invoices.dueOn}: {invoicePeriod.due.toLocaleDateString(CurrentLangInfo.short)}
            </p>
          )}
        </DescriptionField>

        <DescriptionField label={Lang.registry.value}>
          <PriceInput
            value={watch("amount")}
            onChange={(value) => setValue("amount", value)}
          />
        </DescriptionField>

        <DescriptionField label={Lang.registry.description}>
          <Input {...register("description")} placeholder={Lang.registry.descriptionExpensePlaceholder} />
        </DescriptionField>

        <CategoryField
          options={categories}
          value={watch("category")}
          onChange={(value) => setValue("category", value)}
          suggestion={categorySuggestion}
        />

        <DescriptionField label={Lang.registry.tags}>
          <TagsInput
            value={watch("tags")}
            onChange={(value) => setValue("tags", value)}
            placeholder={Lang.commons.typeAndPressEnter}
          />
        </DescriptionField>

        <DescriptionField label={Lang.registry.notes}>
          <Textarea
            {...register("notes")}
            placeholder={Lang.commons.addNotes}
            rows={3}
          />
        </DescriptionField>

        {kind === "purchase" && (
        <Card className="p-4 border-2 border-primary/20 bg-gradient-card">
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <Label htmlFor="installment-toggle" className="text-base font-semibold">
                  {Lang.creditcards.installmentTitle}
                </Label>
                <p className="text-xs text-muted-foreground mt-1">
                  {Lang.creditcards.installmentDescription}
                </p>
              </div>
              <Switch
                id="installment-toggle"
                checked={isInstallment}
                onCheckedChange={(checked) => setValue("isInstallment", checked)}
              />
            </div>

            {isInstallment && (
              <div className="space-y-4 pt-2">
                <DescriptionField label={Lang.creditcards.installmentsLabel}>
                  <Input
                    type="number"
                    min="2"
                    max="24"
                    {...register("installments", { valueAsNumber: true })}
                  />
                  {installmentSummary && (
                    <div className="mt-2 p-3 bg-primary/10 rounded-md border border-primary/20">
                      <p className="text-sm font-medium">{installmentSummary}</p>
                    </div>
                  )}
                </DescriptionField>

                {installmentPreviews.length > 0 && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h4 className="text-sm font-semibold text-foreground">
                        {Lang.creditcards.nextChargesTitle}
                      </h4>
                      <span className="text-xs text-muted-foreground">
                        {Lang.creditcards.installmentsCount(installmentPreviews.length)}
                      </span>
                    </div>
                    <div className="space-y-2 max-h-[400px] overflow-y-auto">
                      {installmentPreviews.map((preview) => (
                        <TransactionItem
                          key={preview.id}
                          title={description || Lang.creditcards.newPurchase}
                          category={categoryName || Lang.creditcards.purchasesCategory}
                          amount={-preview.value}
                          date={preview.date}
                          type="expense"
                          account={cardName}
                          isPaid={preview.isPaid}
                          transactionType="credit"
                          installmentInfo={`${preview.installmentNumber}/${installments}`}
                          originalDate={preview.purchaseDate?.toLocaleDateString(CurrentLangInfo.short)}
                          compact
                        />
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </Card>
        )}

        <DeleteRecord model={deletion} />
      </form>

      <div className="fixed bottom-0 left-0 right-0 z-30 border-t bg-background/95 backdrop-blur-[2px] supports-[backdrop-filter]:bg-background/80 p-4">
        <div className="max-w-4xl mx-auto flex gap-3">
          <Button
            type="button"
            variant="outline"
            className="flex-1"
            onClick={() => navigate(new ToPreviousRoute())}
          >
            {Lang.commons.cancel}
          </Button>
          <Button 
            type="submit" 
            className="flex-1"
            onClick={handleSubmit(onSubmit)}
          >
            {isEdit ? Lang.commons.update : Lang.commons.save}
          </Button>
        </div>
      </div>
    </div>
  );
}

// Navigation Routes
export class AddCreditCardTransactionRoute {}

export class ToPreviousRoute extends AddCreditCardTransactionRoute {}

export interface CreditCardTransactionForm {
  card: string;
  invoiceMonth: string;
  amount: number;
  description: string;
  category: string;
  tags: string[];
  notes: string;
  isInstallment: boolean;
  installments: number;
  /** Day of the purchase, as `YYYY-MM-DD`. */
  date: string;
}

export type CardEntryKind = "purchase" | "refund";

export interface InstallmentPreview {
  id: number;
  date: string;
  monthYear: string;
  installmentNumber: number;
  value: number;
  purchaseDate?: Date;
  isPaid: boolean;
}

export interface AddCreditCardTransactionViewModel {
  navigate: (route: AddCreditCardTransactionRoute) => void;
  isEdit: boolean;
  /** Absent on a form that creates. */
  deletion?: DeleteRecordViewModel;
  /** Present while the opened record cannot be shown yet, or at all. */
  opening?: Opening;
  register: UseFormRegister<CreditCardTransactionForm>;
  handleSubmit: UseFormHandleSubmit<CreditCardTransactionForm>;
  setValue: UseFormSetValue<CreditCardTransactionForm>;
  watch: UseFormWatch<CreditCardTransactionForm>;
  onSubmit: (data: CreditCardTransactionForm) => void;
  cards: SelectListOption[];
  categories: SelectListOption[];
  categorySuggestion: CategoryFieldSuggestion;
  kind: CardEntryKind;
  /** False for an installment of a purchase, which is not turned into a refund. */
  canChooseKind: boolean;
  setKind: (kind: CardEntryKind) => void;
  installmentPreviews: InstallmentPreview[];
  /** When the chosen invoice closes and is due; absent while there is no card. */
  invoicePeriod?: { closing: Date; due: Date };
}
