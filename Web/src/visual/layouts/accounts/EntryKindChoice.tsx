import { DescriptionField } from "@components/ui/description-field";
import { Label } from "@components/ui/label";
import { RadioGroup, RadioGroupItem } from "@components/ui/radio-group";

interface EntryKindChoiceProps<Kind extends string> {
  label: string;
  value: Kind;
  options: { value: Kind; label: string }[];
  onChange: (value: Kind) => void;
  hint?: string;
}

/** Which way the money of an entry goes; the amount is always typed without a sign. */
export default function EntryKindChoice<Kind extends string>({ label, value, options, onChange, hint }: EntryKindChoiceProps<Kind>) {
  return (
    <DescriptionField label={label} description={hint}>
      <RadioGroup aria-label={label} value={value} onValueChange={(next) => onChange(next as Kind)} className="flex flex-wrap gap-4">
        {options.map((option) => (
          <div key={option.value} className="flex items-center space-x-2">
            <RadioGroupItem value={option.value} id={`entry-kind-${option.value}`} />
            <Label htmlFor={`entry-kind-${option.value}`}>{option.label}</Label>
          </div>
        ))}
      </RadioGroup>
    </DescriptionField>
  );
}
