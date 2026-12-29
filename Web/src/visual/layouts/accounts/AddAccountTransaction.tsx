import { ArrowLeft } from "lucide-react";
import { Button } from "@components/ui/button";
import { Input } from "@components/ui/input";
import { Textarea } from "@components/ui/textarea";
import { PriceInput } from "@components/ui/price-input";
import { SelectList, SelectListOption } from "@components/ui/select-list";
import { Checkbox } from "@components/ui/checkbox";
import { TagsInput } from "@components/ui/tags-input";
import { DescriptionField } from "@components/ui/description-field";
import CategoryField, { type CategoryFieldSuggestion } from "@layouts/transactions/CategoryField";
import DeleteRecord, { type DeleteRecordViewModel } from "@layouts/transactions/DeleteRecord";
import RecordState, { type Opening } from "@layouts/transactions/RecordState";
import EntryKindChoice from "@layouts/accounts/EntryKindChoice";

export default function AddAccountTransaction({
  model: {
    isEdit, isIncome, setIsIncome, navigate, register, handleSubmit, setValue, watch, accounts, onSubmit, categories, categorySuggestion,
    deletion,
    opening,
  },
}: {
  model: AccountTransactionViewModel
}) {
  const title = isEdit
    ? (isIncome ? Lang.registry.editIncome : Lang.registry.editExpense)
    : (isIncome ? Lang.registry.newIncome : Lang.registry.newExpense);

  if (opening) return <RecordState title={title} opening={opening} onBack={() => navigate(new ToPreviousRoute())} />;

  return (
    <div className="min-h-screen bg-background pb-32">
      <header className="sticky top-0 z-40 border-b bg-background/95 backdrop-blur-[2px] supports-[backdrop-filter]:bg-background/80">
        <div className="flex h-14 items-center gap-4 px-4">
          <Button variant="ghost" size="icon" onClick={() => navigate(new ToPreviousRoute())}>
            <ArrowLeft className="h-5 w-5" />
          </Button>
          <h1 className="text-lg font-semibold">{title}</h1>
        </div>
      </header>

      <form onSubmit={handleSubmit(onSubmit)} className="p-4 space-y-6 pb-24">
        <EntryKindChoice
          label={Lang.entryKind.label}
          value={isIncome ? "income" : "expense"}
          options={[{ value: "expense", label: Lang.registry.expense }, { value: "income", label: Lang.registry.income }]}
          onChange={(kind) => setIsIncome(kind === "income")}
        />

        <DescriptionField label={Lang.registry.account}>
          <SelectList
            options={accounts}
            value={watch("account")}
            onChange={(value) => setValue("account", value)}
            placeholder={Lang.timeline.selectAccountPlaceholder}
          />
        </DescriptionField>

        <DescriptionField label={Lang.registry.value}>
          <PriceInput
            value={watch("amount")}
            onChange={(value) => setValue("amount", value)}
          />
        </DescriptionField>

        <DescriptionField label={Lang.registry.description}>
          <Input 
            {...register("description")} 
            placeholder={isIncome ? Lang.registry.descriptionIncomePlaceholder : Lang.registry.descriptionExpensePlaceholder}
          />
        </DescriptionField>

        <DescriptionField label={Lang.registry.date}>
          <Input type="date" {...register("date")} />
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

        <DescriptionField label={Lang.registry.status}>
          <div className="flex items-center gap-2">
            <Checkbox
              checked={watch("isPaid")}
              onCheckedChange={(checked) => setValue("isPaid", !!checked)}
            />
            <span className="text-sm">{isIncome ? Lang.registry.received : Lang.registry.paid}</span>
          </div>
        </DescriptionField>
      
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

export interface AccountTransactionForm {
  account: string;
  amount: number;
  description: string;
  date: string;
  category: string;
  tags: string[];
  notes: string;
  isPaid: boolean;
}

export interface AccountTransactionViewModel {
  navigate: (route: AccountTransactionRoute) => void;
  isEdit: boolean;
  /** Absent on a form that creates. */
  deletion?: DeleteRecordViewModel;
  /** Present while the opened record cannot be shown yet, or at all. */
  opening?: Opening;
  isIncome: boolean;
  setIsIncome: (isIncome: boolean) => void;
  register: any;
  accounts: SelectListOption[];
  categories: SelectListOption[];
  categorySuggestion: CategoryFieldSuggestion;
  handleSubmit: (onValid: (data: AccountTransactionForm) => void) => (e: any) => void;
  onSubmit: (data: AccountTransactionForm) => void;
  setValue: (field: keyof AccountTransactionForm, value: any) => void;
  watch: (field: keyof AccountTransactionForm) => any;
}

// Navigation Routes
export class AccountTransactionRoute {}

export class ToPreviousRoute extends AccountTransactionRoute {}
