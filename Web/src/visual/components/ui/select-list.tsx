import * as React from "react";
import { cn } from "@lib/utils";
import { Check, ChevronDown, X } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@components/ui/popover";
import { Button } from "@components/ui/button";
import { Badge } from "@components/ui/badge";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@components/ui/command";
import Icon, { IconDefinition, getIconByCaseInsensitiveName } from "@components/Icons";
import { resolveBankResourceUrl } from "@lib/assetUrls";

export interface SelectListOption {
  label: string;
  value: string;
  iconUrl?: string;
  iconName?: string;
  iconInstance?: IconDefinition;
  backgroundColor?: string;
  subOptions?: SelectListOption[];
}

/** Lowercase and strip accents, so "itau" finds "Itaú". */
const normalizeSearch = (text: string) =>
  text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

/** Match only the visible labels (keywords); the item value is an internal id. */
export function filterByLabel(_value: string, search: string, keywords: string[] = []): number {
  const terms = normalizeSearch(search).split(/\s+/).filter(Boolean);
  const [label = "", ...parents] = keywords.map(normalizeSearch);
  if (terms.every((term) => label.startsWith(term))) return 1;
  if (terms.every((term) => label.includes(term))) return 0.8;
  const haystack = [label, ...parents].join(" ");
  return terms.every((term) => haystack.includes(term)) ? 0.5 : 0;
}

export function findOption(options: SelectListOption[], value: string): SelectListOption | undefined {
  for (const option of options) {
    if (option.value === value) return option;
    const found = option.subOptions && findOption(option.subOptions, value);
    if (found) return found;
  }
  return undefined;
}

export interface SelectListProps {
  options: SelectListOption[];
  value?: string | string[];
  onChange?: (value: string | string[]) => void;
  placeholder?: string;
  allowSelectHeader?: boolean;
  multiple?: boolean;
  /** Shows a button that calls onChange("") when an option is selected. Ignored with `multiple`. */
  clearable?: boolean;
  /** Accessible name of the trigger, for when no visible label is linked to it. */
  "aria-label"?: string;
  className?: string;
}

const SelectList = React.forwardRef<HTMLButtonElement, SelectListProps>(
  ({ options, value, onChange, placeholder = Lang.commons.selectOptions("..."), allowSelectHeader = true, multiple = false, clearable = false, "aria-label": ariaLabel, className }, ref) => {
    const [open, setOpen] = React.useState(false);
    const container = React.useRef<HTMLDivElement>(null);
    const selectedValues = React.useMemo(
      () => (multiple ? (Array.isArray(value) ? value : value ? [value] : []) : typeof value === "string" ? [value] : []),
      [multiple, value]
    );
    
    const selectedOption = !multiple && typeof value === "string" ? findOption(options, value) : undefined;
    const selectedOptions = React.useMemo(
      () => selectedValues.map((selectedValue) => findOption(options, selectedValue)).filter(Boolean) as SelectListOption[],
      [options, selectedValues]
    );

    const renderIcon = (option: SelectListOption) => {
      const bgColor = option.backgroundColor || "hsl(var(--muted))";
      const iconSrc = resolveBankResourceUrl(option.iconUrl);
      
      if (iconSrc) {
        return (
          <div 
            className="w-8 h-8 rounded-full shrink-0 overflow-hidden"
            style={{
              backgroundColor: bgColor,
              backgroundImage: `url(${iconSrc})`,
              backgroundPosition: "center",
              backgroundRepeat: "no-repeat",
              backgroundSize: "cover",
            }}
          />
        );
      }
      
      if (option.iconInstance) {
        return (
          <div 
            className="w-8 h-8 rounded-full flex items-center justify-center"
            style={{ backgroundColor: bgColor }}
          >
            <Icon icon={option.iconInstance} className="w-4 h-4" />
          </div>
        );
      }
      
      if (option.iconName) {
        const iconDef = getIconByCaseInsensitiveName(option.iconName);
        return (
          <div 
            className="w-8 h-8 rounded-full flex items-center justify-center"
            style={{ backgroundColor: bgColor }}
          >
            <Icon icon={iconDef} className="w-4 h-4" />
          </div>
        );
      }
      
      return null;
    };

    const toggleValue = (nextValue: string) => {
      if (!multiple) {
        onChange?.(nextValue);
        setOpen(false);
        return;
      }

      const nextValues = selectedValues.includes(nextValue)
        ? selectedValues.filter((item) => item !== nextValue)
        : [...selectedValues, nextValue];

      onChange?.(nextValues);
    };

    const renderOptions = (opts: SelectListOption[], level = 0, parents: string[] = []) => {
      return opts.map((option) => (
        <React.Fragment key={option.value}>
          <CommandItem
            value={option.value}
            keywords={[option.label, ...parents]}
            onSelect={() => {
              if (allowSelectHeader || !option.subOptions) {
                toggleValue(option.value);
              }
            }}
            className={cn(
              "flex items-center gap-3",
              level > 0 && "pl-12",
              !allowSelectHeader && option.subOptions && "opacity-60 cursor-not-allowed"
            )}
            disabled={!allowSelectHeader && !!option.subOptions}
          >
            {renderIcon(option)}
            <span className="flex-1">{option.label}</span>
            {selectedValues.includes(option.value) && <Check className="h-4 w-4" />}
          </CommandItem>
          {option.subOptions && renderOptions(option.subOptions, level + 1, [option.label, ...parents])}
        </React.Fragment>
      ));
    };

    const select = (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            ref={ref}
            variant="outline"
            role="combobox"
            aria-expanded={open}
            aria-label={ariaLabel}
            className={cn("w-full justify-between min-h-10 h-auto", className)}
          >
            {multiple ? (
              selectedOptions.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1 pr-2">
                  {selectedOptions.map((option) => (
                    <Badge key={option.value} variant="secondary" className="max-w-full">
                      <span className="truncate">{option.label}</span>
                    </Badge>
                  ))}
                </div>
              ) : (
                <span className="text-muted-foreground">{placeholder}</span>
              )
            ) : selectedOption ? (
              <div className="flex min-w-0 items-center gap-3">
                {renderIcon(selectedOption)}
                <span className="truncate">{selectedOption.label}</span>
              </div>
            ) : (
              <span className="text-muted-foreground">{placeholder}</span>
            )}
            <ChevronDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        {/* On a short screen only what fits beside the trigger: the list scrolls inside it */}
        <PopoverContent
          className="flex w-[var(--radix-popover-trigger-width)] max-h-[min(24rem,var(--radix-popover-content-available-height))] flex-col overflow-hidden p-0"
          align="start"
          collisionPadding={8}
        >
          <Command className="h-auto min-h-0" filter={filterByLabel}>
            <CommandInput placeholder={`${Lang.commons.search}...`} />
            <CommandList className="max-h-none min-h-0 flex-1">
              <CommandEmpty>{Lang.commons.noResults}</CommandEmpty>
              <CommandGroup>
                {renderOptions(options)}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    );

    if (!clearable) return select;
    // The wrapper stays without a selection, so that clearing does not remount the trigger and lose the focus.
    return (
      <div ref={container} className="flex items-center gap-1">
        <div className="min-w-0 flex-1">{select}</div>
        {selectedOption && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={`${Lang.commons.clear}: ${selectedOption.label}`}
            onClick={() => {
              container.current?.querySelector<HTMLButtonElement>('[role="combobox"]')?.focus();
              onChange?.("");
            }}
          >
            <X className="h-4 w-4" />
          </Button>
        )}
      </div>
    );
  }
);
SelectList.displayName = "SelectList";

export { SelectList };
