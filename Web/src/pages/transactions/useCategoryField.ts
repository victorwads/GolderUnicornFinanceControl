import { useCategorySuggestion, type TransactionDirection } from "@features/categorization";
import type { CategoryFieldSuggestion } from "@layouts/transactions/CategoryField";

interface CategoryFieldOptions<SetValue> {
  watch: (field: "description" | "amount" | "category") => unknown;
  setValue: SetValue;
  direction: TransactionDirection;
  transactionId?: string;
}

/**
 * Connects the category suggestion to a transaction form.
 * Give the returned setValue to the layout only: it is how a choice made by the user is recognized.
 */
export function useCategoryField<SetValue extends (field: any, value: any, options?: any) => void>(
  { watch, setValue, direction, transactionId }: CategoryFieldOptions<SetValue>
): { setValue: SetValue; categorySuggestion: CategoryFieldSuggestion } {
  const { mode, suggestion, onCategorySelected } = useCategorySuggestion({
    description: (watch("description") as string | undefined) ?? "",
    amount: watch("amount") as number | undefined,
    direction,
    categoryId: (watch("category") as string | undefined) ?? "",
    onAutoFill: (categoryId) => setValue("category", categoryId),
    transactionId,
  });

  const setFormValue = ((field, value, options) => {
    if (field === "category") onCategorySelected(value);
    setValue(field, value, options);
  }) as SetValue;

  return {
    setValue: setFormValue,
    categorySuggestion: {
      isAutoFilled: mode === "suggested",
      suggestedCategoryId: mode === "none" ? suggestion?.categoryId : undefined,
    },
  };
}
