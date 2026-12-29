import { fireEvent, render, renderHook, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { RemountOnPathChange } from './RemountOnPathChange';
import { useSingleSubmit } from './useSingleSubmit';

describe('useSingleSubmit', () => {
  it('ignores repeated submits while saving and after it saved', async () => {
    let finish = () => {};
    const submit = vi.fn((_: string) => new Promise<void>((resolve) => { finish = resolve; }));
    const { result } = renderHook(() => useSingleSubmit(submit));
    const first = result.current('x');
    await result.current('x');
    finish();
    await first;
    await result.current('x');
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it('allows a new attempt after a refusal or an error', async () => {
    const submit = vi.fn<(data: string) => Promise<false | void>>()
      .mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
    const { result } = renderHook(() => useSingleSubmit(submit));
    await result.current('x');
    await expect(result.current('x')).rejects.toThrow('offline');
    await result.current('x');
    expect(submit).toHaveBeenCalledTimes(3);
  });
});

describe('RemountOnPathChange', () => {
  it('does not carry the state of an opened record to the create route', () => {
    const Form = () => {
      const { pathname } = useLocation();
      const [opened] = useState(pathname);
      const navigate = useNavigate();
      return <button onClick={() => navigate('/entry/create')}>{opened}</button>;
    };
    const Page = () => <RemountOnPathChange><Form /></RemountOnPathChange>;
    render(
      <MemoryRouter initialEntries={['/entry/t1']}><Routes>
        <Route path="/entry/create" element={<Page />} />
        <Route path="/entry/:id" element={<Page />} />
      </Routes></MemoryRouter>
    );
    fireEvent.click(screen.getByText('/entry/t1'));
    expect(screen.queryByText('/entry/create')).not.toBeNull();
  });
});
