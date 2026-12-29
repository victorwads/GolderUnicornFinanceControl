import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCreateTransferModel } from './CreateTransfer.model';

const { repositories } = vi.hoisted(() => ({ repositories: {} as any }));
vi.mock('@repositories', () => ({ default: () => repositories, waitUntilReady: async () => undefined }));

process.env.TZ = 'America/Sao_Paulo';

function wrapper(path: string, pattern = path) {
  return ({ children }: { children: ReactNode }) => (
    <MemoryRouter initialEntries={[path]}><Routes>
      <Route path={pattern} element={children} />
      <Route path="*" element={null} />
    </Routes></MemoryRouter>
  );
}

describe('transfer dates in America/Sao_Paulo', () => {
  const saveAll = vi.fn(async (_: any[]) => undefined);
  const form = { fromAccount: 'a', toAccount: 'b', amount: 10, date: '2026-01-01', tags: [], notes: '' };

  beforeEach(() => {
    saveAll.mockClear();
    window.alert = vi.fn();
    repositories.accounts = { getCacheWithBank: () => [] };
    repositories.accountTransactions = { saveAll };
  });

  it('saves both sides on the chosen local day', async () => {
    const { result } = renderHook(useCreateTransferModel, { wrapper: wrapper('/create') });
    await act(async () => result.current.onSubmit(form));
    expect(saveAll.mock.calls[0][0].map((item) => item.date)).toEqual([new Date(2026, 0, 1), new Date(2026, 0, 1)]);
  });

  it('refuses an empty date', async () => {
    const { result } = renderHook(useCreateTransferModel, { wrapper: wrapper('/create') });
    await act(async () => result.current.onSubmit({ ...form, date: '' }));
    expect(saveAll).not.toHaveBeenCalled();
  });
});
