import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import DatePicker from './DatePicker';

process.env.TZ = 'America/Sao_Paulo';

describe('DatePicker in America/Sao_Paulo', () => {
  it('shows and returns the local day', () => {
    const onChange = vi.fn();
    const { container } = render(<DatePicker value={new Date(2026, 2, 1, 23, 30)} min={new Date(2026, 1, 1, 22)} onChange={onChange} />);
    const input = container.querySelector('input')!;
    expect(input.value).toBe('2026-03-01');
    expect(input.min).toBe('2026-02-01');
    fireEvent.change(input, { target: { value: '2026-03-05' } });
    expect(onChange).toHaveBeenLastCalledWith(new Date(2026, 2, 5));
  });

  it('accepts the partial years sent while the year is typed', () => {
    const onChange = vi.fn();
    const { container } = render(<DatePicker value={new Date(2026, 2, 1)} onChange={onChange} />);
    fireEvent.change(container.querySelector('input')!, { target: { value: '0002-03-01' } });
    expect(onChange.mock.calls[0][0].getFullYear()).toBe(2);
  });
});
