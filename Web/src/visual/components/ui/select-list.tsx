import * as React from "react";
import { cn } from "@lib/utils";
import { Check, ChevronDown } from "lucide-react";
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

export interface SelectListProps {
  options: SelectListOption[];
  value?: string | string[];
  onChange?: (value: string | string[]) => void;
  placeholder?: string;
  allowSelectHeader?: boolean;
  multiple?: boolean;
  className?: string;
}

const SelectList = React.forwardRef<HTMLButtonElement, SelectListProps>(
  ({ options, value, onChange, placeholder = Lang.commons.selectOptions("..."), allowSelectHeader = true, multiple = false, className }, ref) => {
    const [open, setOpen] = React.useState(false);
    const selectedValues = React.useMemo(
      () => (multiple ? (Array.isArray(value) ? value : value ? [value] : []) : typeof value === "string" ? [value] : []),
      [multiple, value]
    );
    
    const findOption = (opts: SelectListOption[], val: string): SelectListOption | undefined => {
      for (const opt of opts) {
        if (opt.value === val) return opt;
        if (opt.subOptions) {
          const found = findOption(opt.subOptions, val);
          if (found) return found;
        }
      }
      return undefined;
    };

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

    return (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            ref={ref}
            variant="outline"
            role="combobox"
            aria-expanded={open}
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
              <div className="flex items-center gap-3">
                {renderIcon(selectedOption)}
                <span>{selectedOption.label}</span>
              </div>
            ) : (
              <span className="text-muted-foreground">{placeholder}</span>
            )}
            <ChevronDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-[var(--radix-popover-trigger-width)] max-h-[24rem] overflow-hidden p-0" align="start">
          <Command className="max-h-[24rem]" filter={filterByLabel}>
            <CommandInput placeholder={`${Lang.commons.search}...`} />
            <CommandList className="max-h-[calc(24rem-2.75rem)]">
              <CommandEmpty>{Lang.commons.noResults}</CommandEmpty>
              <CommandGroup>
                {renderOptions(options)}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    );
  }
);
SelectList.displayName = "SelectList";

export { SelectList };
