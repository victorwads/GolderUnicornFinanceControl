import { Sparkles } from "lucide-react";
import { Button } from "@components/ui/button";
import { DescriptionField } from "@components/ui/description-field";
import { findOption, SelectList, SelectListOption } from "@components/ui/select-list";

interface CategoryFieldProps {
  options: SelectListOption[];
  value: string;
  onChange: (categoryId: string) => void;
  suggestion: CategoryFieldSuggestion;
}

export default function CategoryField({ options, value, onChange, suggestion }: CategoryFieldProps) {
  const suggested = suggestion.suggestedCategoryId ? findOption(options, suggestion.suggestedCategoryId) : undefined;

  return (
    <DescriptionField label={Lang.registry.category}>
      <SelectList
        aria-label={Lang.registry.category}
        options={options}
        value={value}
        onChange={(categoryId) => onChange(categoryId as string)}
        placeholder={Lang.timeline.selectCategoriesPlaceholder}
        clearable
      />
      <div aria-live="polite">
        {suggestion.isAutoFilled && (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Sparkles className="h-3.5 w-3.5" aria-hidden />
            {Lang.categorySuggestion.autoFilled}
          </p>
        )}
        {suggested && (
          <Button type="button" variant="secondary" size="sm" className="h-auto max-w-full gap-1.5 py-1.5" onClick={() => onChange(suggested.value)}>
            <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 truncate">{Lang.categorySuggestion.use(suggested.label)}</span>
          </Button>
        )}
      </div>
    </DescriptionField>
  );
}

export interface CategoryFieldSuggestion {
  /** Offered to the user, and not written in the field. */
  suggestedCategoryId?: string;
  /** The current value came from the suggestion, not from the user. */
  isAutoFilled: boolean;
}
