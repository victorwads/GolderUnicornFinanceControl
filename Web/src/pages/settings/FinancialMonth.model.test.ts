import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useFinancialMonthModel } from './FinancialMonth.model';

const { user } = vi.hoisted(() => ({ user: {} as any }));
vi.mock('@repositories', () => ({ default: () => ({ user }), readLocalFinancialMonth: () => ({ day: 1, mode: 'start', timeZone: 'UTC' }) }));

describe('financial month setting', () => {
  beforeEach(() => {
    user.getFinancialMonth = vi.fn(async () => ({ day: 5, mode: 'start', timeZone: 'UTC' }));
    user.setFinancialMonth = vi.fn(async () => undefined);
    window.confirm = vi.fn(() => true);
    window.alert = vi.fn();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
  });
  async function open() {
    const { result } = renderHook(useFinancialMonthModel);
    await waitFor(() => expect(result.current.monthStartDay).toEqual([5]));
    return result;
  }

  it('asks once, when the slider is released, and shows the change after the server accepts it', async () => {
    const result = await open();
    let accept = () => {};
    user.setFinancialMonth = vi.fn(() => new Promise<void>((resolve) => { accept = resolve; }));
    act(() => result.current.setMonthStartDay([9]));
    act(() => result.current.setMonthStartDay([12]));
    expect(window.confirm).not.toHaveBeenCalled();
    act(() => result.current.saveMonthStartDay([12]));
    act(() => result.current.setMonthNameMode('next'));
    expect(window.confirm).toHaveBeenCalledTimes(1);
    expect(result.current.isSavingMonth).toBe(true);
    await act(async () => accept());
    expect(user.setFinancialMonth.mock.calls).toEqual([[{ day: 12, mode: 'start' }]]);
    expect(result.current.monthStartDay).toEqual([12]);
    expect(result.current.isSavingMonth).toBe(false);
  });

  it('does not ask when the value is the same', async () => {
    const result = await open();
    act(() => result.current.setMonthStartDay([8]));
    await act(async () => result.current.saveMonthStartDay([5]));
    await act(async () => result.current.setMonthNameMode('start'));
    expect(window.confirm).not.toHaveBeenCalled();
    expect(user.setFinancialMonth).not.toHaveBeenCalled();
  });

  it.each(['refused by the person', 'refused by the server', 'offline'])('keeps the previous value when %s', async (reason) => {
    const result = await open();
    if (reason === 'refused by the person') window.confirm = vi.fn(() => false);
    if (reason === 'refused by the server') user.setFinancialMonth = vi.fn(async () => { throw new Error('denied'); });
    if (reason === 'offline') Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    act(() => result.current.setMonthStartDay([20]));
    await act(async () => result.current.saveMonthStartDay([20]));
    await act(async () => result.current.setMonthNameMode('next'));
    expect(result.current.monthStartDay).toEqual([5]);
    expect(result.current.monthNameMode).toBe('start');
    expect(window.alert).toHaveBeenCalledTimes(reason === 'refused by the person' ? 0 : 2);
  });
});
