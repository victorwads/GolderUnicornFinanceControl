import { UseFormRegister, UseFormHandleSubmit, UseFormSetValue, UseFormWatch } from "react-hook-form";
import { ArrowLeft } from "lucide-react";
import { Button } from "@components/ui/button";
import { Input } from "@components/ui/input";
import { PriceInput } from "@components/ui/price-input";
import { SelectList, SelectListOption } from "@components/ui/select-list";
import { DescriptionField } from "@components/ui/description-field";
import { Checkbox } from "@components/ui/checkbox";
import { Label } from "@components/ui/label";
import { useIsLandscapeLayout } from "@hooks/use-mobile";
import { cn } from "@lib/utils";
import DeleteRecord, { type DeleteRecordViewModel } from "@layouts/transactions/DeleteRecord";

export default function CreateCreditCard({
  model: {
    navigate,
    isEdit,
    register,
    handleSubmit,
    setValue,
    watch,
    onSubmit,
    deletion,
    brands,
    accounts,
    dayErrors,
    invoiceExample,
  }
}: {
  model: CreditCardViewModel
}) {
  const isLandscapeLayout = useIsLandscapeLayout();
  const dayError = (id: string, isInvalid: boolean) => isInvalid && (
    <p id={id} role="alert" className="text-sm text-destructive">{Lang.cardDays.invalid}</p>
  );
  const date = (value: Date) => value.toLocaleDateString(CurrentLangInfo.short);

  return (
    <div className={cn("bg-background", isLandscapeLayout ? "min-h-full" : "min-h-screen pb-20")}>
      <header className="sticky top-0 z-40 border-b bg-background/95 backdrop-blur-[2px] supports-[backdrop-filter]:bg-background/80">
        <div className="flex h-14 items-center gap-4 px-4">
          <Button variant="ghost" size="icon" onClick={() => navigate(new ToPreviousRoute())}>
            <ArrowLeft className="h-5 w-5" />
          </Button>
          <h1 className="text-lg font-semibold">{isEdit ? Lang.creditcards.editCreditCard : Lang.creditcards.addCreditCard}</h1>
        </div>
      </header>

      <form onSubmit={handleSubmit(onSubmit)} className={cn("space-y-6 p-4", isLandscapeLayout ? "mx-auto max-w-3xl pb-28" : "")}>
        <DescriptionField label={Lang.creditcards.cardName}>
          <Input {...register("name")} placeholder="Ex: Nubank Gold" />
        </DescriptionField>

        <DescriptionField label={Lang.creditcards.limit}>
          <PriceInput
            value={watch("limit")}
            onChange={(value) => setValue("limit", value)}
          />
        </DescriptionField>

        <DescriptionField label={Lang.creditcards.brand}>
          <SelectList
            options={brands}
            value={watch("brand")}
            onChange={(value) => setValue("brand", value)}
            placeholder={Lang.creditcards.selectBrand}
          />
        </DescriptionField>

        <DescriptionField label={Lang.creditcards.linkedAccount}>
          <SelectList
            options={accounts}
            value={watch("account")}
            onChange={(value) => setValue("account", value)}
            placeholder={Lang.timeline.selectAccountPlaceholder}
          />
        </DescriptionField>

        <DescriptionField
          label={Lang.creditcards.closingDay}
          htmlFor="closing-day"
          description={Lang.creditcards.closingDayDescription}
        >
          <Input
            id="closing-day"
            type="number"
            min="1"
            max="31"
            aria-invalid={dayErrors.closingDay}
            aria-describedby={dayErrors.closingDay ? "closing-day-error" : undefined}
            {...register("closingDay", { valueAsNumber: true })}
          />
          {dayError("closing-day-error", dayErrors.closingDay)}
        </DescriptionField>

        <DescriptionField
          label={Lang.creditcards.dueDay}
          htmlFor="due-day"
          description={Lang.creditcards.dueDayDescription}
        >
          <Input
            id="due-day"
            type="number"
            min="1"
            max="31"
            aria-invalid={dayErrors.dueDay}
            aria-describedby={dayErrors.dueDay ? "due-day-error" : undefined}
            {...register("dueDay", { valueAsNumber: true })}
          />
          {dayError("due-day-error", dayErrors.dueDay)}
        </DescriptionField>

        {invoiceExample && (
          <p className="rounded-lg bg-muted p-4 text-sm" aria-live="polite">
            {Lang.cardDays.example(
              new Date(invoiceExample.year, invoiceExample.month - 1, 1).toLocaleDateString(CurrentLangInfo.short, { month: "long", year: "numeric" }),
              date(invoiceExample.closing),
              date(invoiceExample.due),
            )}
          </p>
        )}

        {isEdit && (
          <DescriptionField label={Lang.cardArchive.badge} description={Lang.cardArchive.hint}>
            <div className="flex items-center gap-2">
              <Checkbox id="card-archived" checked={watch("archived")} onCheckedChange={(checked) => setValue("archived", !!checked)} />
              <Label htmlFor="card-archived" className="text-sm font-normal">{Lang.cardArchive.badge}</Label>
            </div>
          </DescriptionField>
        )}
      
        <DeleteRecord model={deletion} />
      </form>

      <div className={cn(
        "z-30 border-t bg-background/95 p-4 backdrop-blur-[2px] supports-[backdrop-filter]:bg-background/80",
        isLandscapeLayout ? "sticky bottom-0" : "fixed bottom-0 left-0 right-0"
      )}>
        <div className={cn("mx-auto flex gap-3", isLandscapeLayout ? "max-w-3xl" : "max-w-4xl")}>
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
export class CreateCreditCardRoute {}

export class ToPreviousRoute extends CreateCreditCardRoute {}

export interface CreditCardForm {
  name: string;
  limit: number;
  brand: string;
  account: string;
  closingDay: number;
  dueDay: number;
  archived: boolean;
}

export interface CreditCardViewModel {
  navigate: (route: CreateCreditCardRoute) => void;
  isEdit: boolean;
  /** Absent on a form that creates. */
  deletion?: DeleteRecordViewModel;
  register: UseFormRegister<CreditCardForm>;
  handleSubmit: UseFormHandleSubmit<CreditCardForm>;
  setValue: UseFormSetValue<CreditCardForm>;
  watch: UseFormWatch<CreditCardForm>;
  onSubmit: (data: CreditCardForm) => void;
  brands: SelectListOption[];
  accounts: SelectListOption[];
  /** The days that are not a whole number from 1 to 31. */
  dayErrors: { closingDay: boolean; dueDay: boolean };
  /** Where a purchase made today goes; absent while a day is wrong. */
  invoiceExample?: { month: number; year: number; closing: Date; due: Date };
}
