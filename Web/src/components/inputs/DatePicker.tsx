import { parseLocalDate, toDateInputValue } from '@utils/LocalDate';
import { InputField, InputGroup } from './index';

export interface DatePickerProps {
  label?: string;
  value: Date | null;
  onChange: (value: Date | null) => void;
  min?: Date;
  max?: Date;
  disabled?: boolean;
}

export default function DatePicker({ label, value, onChange, min, max, disabled }: DatePickerProps) {
  const formatted = value ? toDateInputValue(value) : '';

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    onChange(parseLocalDate(e.target.value) ?? null);
  };

  const input = (
    <InputField
      type="date"
      value={formatted}
      onChange={handleChange}
      min={min ? toDateInputValue(min) : undefined}
      max={max ? toDateInputValue(max) : undefined}
      disabled={disabled}
    />
  );

  return label ? <InputGroup label={label}>{input}</InputGroup> : input;
}
