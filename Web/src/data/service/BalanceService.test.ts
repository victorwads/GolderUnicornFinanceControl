import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Account, AccountsRegistry, CreditCardInvoice, RegistryType, TransferTransaction } from '@models';
import FinancialMonthPeriod from '@utils/FinancialMonthPeriod';
import { type Balances, BalanceService, getBalanceStatus } from './BalanceService';
import { FakePeriodRepository, FakeBalanceCache } from './testing/fakePeriodData';

const NOW = new Date(2026, 5, 15);
const ACCOUNTS = ['a', 'b', 'c'];
const INITIAL: Record<string, number> = { a: 0, b: 10.1, c: -20.2 };
const originalZone = process.env.TZ;

function entry(accountId: string, value: number, date: Date, paid = true) {
  return new AccountsRegistry('', RegistryType.ACCOUNT, accountId, value, '', date, paid);
}
function invoice(accountId: string, value: number, date: Date) {
  return new CreditCardInvoice('', 'card', date, 2026, 1, value, date, accountId, value);
}

/** A device. The server data and the saved balances can be shared with another one. */
function setup({ entries = [], invoices = [], period = new FinancialMonthPeriod(1), store = new FakeBalanceCache(period) }: {
  entries?: AccountsRegistry[]; invoices?: CreditCardInvoice[]; period?: FinancialMonthPeriod; store?: FakeBalanceCache;
}) {
  const models = ACCOUNTS.map((id) => ({ id, name: id, initialBalance: INITIAL[id] }) as Account);
  const accounts = {
    getCache: () => models, getLocalById: (id: string) => models.find((item) => item.id === id), addUpdatedEventListenner: () => () => undefined,
  } as any;
  const entriesRepo = new FakePeriodRepository(entries, (item) => item.date);
  const invoicesRepo = new FakePeriodRepository(invoices, (item) => item.paymentDate);
  const balances = new BalanceService(accounts, entriesRepo, invoicesRepo, store, period);
  const direct = (id: string, date: Date) => {
    const { end } = period.getPeriodForDate(date);
    const values = [
      ...entries.filter((item) => item.accountId === id && item.paid && item.date <= end).map((item) => item.value),
      ...invoices.filter((item) => item.paid && item.paymentAccountId === id && item.paymentDate! <= end).map((item) => -item.value),
    ];
    return values.reduce((sum, value) => sum + Math.round(value * 1000), Math.round(INITIAL[id] * 1000)) / 1000;
  };
  const load = async (date = NOW, now = NOW) => {
    const result = await balances.load(ACCOUNTS, date, now);
    await new Promise((resolve) => setTimeout(resolve));
    return result;
  };
  return { accounts: models, balances, entriesRepo, invoicesRepo, store, direct, load, entries, invoices, period };
}
const history = () => Array.from({ length: 24 }, (_, index) => entry(ACCOUNTS[index % 3], index + 1, new Date(2024, 5 + index, 10)));

describe('BalanceService', () => {
  beforeEach(() => { vi.spyOn(console, 'warn').mockClear().mockImplementation(() => undefined); });
  afterEach(() => { process.env.TZ = originalZone ?? 'UTC'; });
  const expectDirect = (context: ReturnType<typeof setup>, accounts: Map<string, number>, date = NOW) => {
    ACCOUNTS.forEach((id) => expect(accounts.get(id)).toBe(context.direct(id, date)));
  };

  it('asks again, with internet, for entries that could not be read', async () => {
    vi.useFakeTimers({ now: NOW });
    try {
      const { balances, entriesRepo, direct } = setup({ entries: history() });
      entriesRepo.online = false;
      const seen: Balances[] = [];
      const stop = balances.watch(() => ACCOUNTS, NOW, (result) => seen.push(result));
      await vi.advanceTimersByTimeAsync(1000);
      // Never a partial sum
      expect(seen).toEqual([{ accounts: new Map(), complete: false }]);
      entriesRepo.online = true;
      await vi.advanceTimersByTimeAsync(30_000);
      expect(seen.slice(1).map(({ accounts }) => accounts.get('a'))).toEqual([direct('a', NOW)]);
      stop();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads the whole history only once, and saves every month up to the current one', async () => {
    const current = entry('a', 7, new Date(2026, 5, 3));
    const context = setup({ entries: [...history(), current] });
    expectDirect(context, (await context.load()).accounts);
    expect(context.entriesRepo.walks).toBe(1);
    expect(Object.keys(context.store.balances.a)).toHaveLength(26);
    expect(context.store.balances.a['2026-06']).toBe(context.direct('a', NOW) * 1000);
    expect(context.store.balances.a['2026-07']).toBeUndefined();

    context.entriesRepo.serverReads = [];
    await context.load();
    expect(context.entriesRepo.walks).toBe(1);
  });

  it('with saved balances, another device reads no entry', async () => {
    const current = [entry('a', 7, new Date(2026, 5, 3)), entry('b', -3, new Date(2026, 5, 9))];
    const paid = invoice('a', 5, new Date(2026, 5, 4));
    const first = setup({ entries: [...history(), ...current], invoices: [invoice('b', 9, new Date(2025, 1, 4)), paid] });
    await first.load();

    const home = setup({ entries: first.entries, invoices: first.invoices, store: first.store });
    const { accounts, complete } = await home.load();
    expectDirect(home, accounts);
    expect(complete).toBe(true);
    expect([...home.entriesRepo.serverReads, ...home.invoicesRepo.serverReads, ...home.entriesRepo.loaded, ...home.invoicesRepo.loaded]).toEqual([]);
    expect(home.entriesRepo.walks + home.invoicesRepo.walks).toBe(0);
    expect(home.store.saves).toHaveLength(1);

  });

  it('a closed month that is saved reads no entry', async () => {
    const context = setup({ entries: history() });
    await context.load();
    const other = setup({ entries: context.entries, store: context.store });
    expectDirect(other, (await other.load(new Date(2025, 2, 10))).accounts, new Date(2025, 2, 10));
    expect(other.entriesRepo.loaded.size).toBe(0);
  });

  it.each([true, false])('when the month turns, starts from the last one and saves the new month only if the server confirms it (%s)', async (isConfirmed) => {
    const june = entry('a', 7, new Date(2026, 5, 3));
    const july = entry('a', 9, new Date(2026, 6, 1));
    const context = setup({ entries: [...history(), june] });
    await context.load();
    context.entries.push(july);
    context.store.change([july]);
    if (!isConfirmed) await context.entriesRepo.loadPeriod(context.period.getPeriodForDate(july.date));
    context.entriesRepo.confirmsLocal = isConfirmed;
    const now = new Date(2026, 6, 2);
    expectDirect(context, (await context.load(now, now)).accounts, now);
    expect(context.entriesRepo.walks).toBe(1);
    expect(context.store.balances.a['2026-06']).toBe(context.direct('a', NOW) * 1000);
    expect(context.store.balances.a['2026-07']).toBe(isConfirmed ? context.direct('a', now) * 1000 : undefined);
  });

  it('after a change in a past month, starts from the month before it', async () => {
    const context = setup({ entries: history() });
    await context.load();
    const changed = context.entries.find((item) => item.accountId === 'a' && item.date.getFullYear() === 2026)!;
    changed.value = 500;
    context.store.change([changed, changed]);
    context.entriesRepo.loaded.clear();
    expectDirect(context, (await context.load()).accounts);
    expect(context.entriesRepo.walks).toBe(1);
    expect([...context.entriesRepo.loaded].every(({ date }) => date >= new Date(changed.date.getFullYear(), changed.date.getMonth(), 1))).toBe(true);
  });

  it('a new entry in the current month sums only that month again', async () => {
    const context = setup({ entries: history() });
    await context.load();
    const saves = context.store.saves.length;
    const added = entry('a', 30, NOW);
    context.entries.push(added);
    context.store.change([added]);
    context.entriesRepo.loaded.clear();
    expectDirect(context, (await context.load()).accounts);
    expect([...context.entriesRepo.loaded]).toEqual([added]);
    expect(context.store.saves.slice(saves)).toEqual([{ a: { '2026-06': context.direct('a', NOW) * 1000 } }]);
  });

  it('reads the history once for screens that ask at the same time', async () => {
    const context = setup({ entries: history() });
    await Promise.all([context.load(), context.load(), context.load(new Date(2025, 1, 1))]);
    expect(context.entriesRepo.walks).toBe(1);
  });

  it('offline, sums what is on the device and saves nothing', async () => {
    const context = setup({ entries: history() });
    await context.load();
    context.store.online = context.entriesRepo.online = context.invoicesRepo.online = false;
    context.store.saves = [];
    for (const added of [entry('a', 30, NOW), entry('b', 4, new Date(2025, 3, 3))]) {
      context.entries.push(added);
      context.store.change([added]);
      expectDirect(context, (await context.load()).accounts);
    }
    expect(context.store.saves).toEqual([]);
  });

  it('says when entries are missing on this device, and does not save', async () => {
    const context = setup({ entries: history() });
    context.entriesRepo.online = false;
    // Never a partial sum: nothing is known yet
    const missing = await context.load();
    expect(missing).toEqual({ accounts: new Map(), complete: false });
    expect(getBalanceStatus(missing)).toBe('unavailable');
    expect(context.store.saves).toEqual([]);
    context.entriesRepo.online = true;
    const { accounts, complete } = await context.load();
    expect(complete).toBe(true);
    expectDirect(context, accounts);
  });

  it('does not keep what was computed while an entry changed', async () => {
    const context = setup({ entries: history() });
    const loading = context.balances.load(ACCOUNTS, NOW, NOW);
    await Promise.resolve();
    await Promise.resolve();
    const past = entry('b', 4, new Date(2025, 3, 3));
    context.entries.push(past);
    context.store.change([past]);
    await loading;
    expectDirect(context, (await context.load()).accounts);
  });

  it.each([['the last months', false], ['the whole history', true]])('does not keep a balance opened just before a change arrives (sums %s)', async (_, isWhole) => {
    const context = setup({ entries: history() });
    await context.load();
    // Another device, that still has to sum the last two closed months, or everything
    for (const months of Object.values(context.store.balances)) {
      Object.keys(months).filter((month) => isWhole || month >= '2026-04').forEach((month) => delete months[month]);
    }
    const other = setup({ entries: context.entries, store: context.store });
    const past = entry('a', 500, new Date(2025, 2, 3));
    const { open } = context.store;
    // Without any saved month they are opened again, now of every account
    let openings = isWhole ? 2 : 1;
    context.store.open = async (ids) => {
      const opened = await open(ids);
      if (--openings === 0) context.store.change([past]);
      return opened;
    };
    await other.load();
    expect(openings).toBe(0);
    context.store.open = open;
    // The change was told before its entry arrived
    context.entries.push(past);
    for (let read = 0; read < 3; read++) expectDirect(other, (await other.load()).accounts);
    // Nor was it saved for the other devices
    const third = setup({ entries: context.entries, store: context.store });
    expectDirect(third, (await third.load()).accounts);
  });

  describe('while the server does not answer', () => {
    /** The app opened again on a device that has everything, with the balances saved. */
    async function reopen(isUnsaved = true) {
      const before = setup({ entries: [...history(), entry('a', 7, new Date(2026, 5, 3))] });
      await before.load();
      const context = setup({ entries: before.entries, store: before.store });
      await context.load();
      context.store.saves = [];
      // The current month still has to be summed
      if (isUnsaved) {
        for (const months of Object.values(context.store.balances)) delete months['2026-06'];
        for (const repo of [context.entriesRepo, context.invoicesRepo]) await repo.loadPeriod(context.period.getPeriodForDate(NOW));
      }
      // Another service: nothing of this session
      const balances = new BalanceService(
        { getCache: () => context.accounts, getLocalById: (id: string) => context.accounts.find((item) => item.id === id), addUpdatedEventListenner: () => () => undefined } as any,
        context.entriesRepo, context.invoicesRepo, context.store, context.period
      );
      let answer = () => {};
      context.entriesRepo.answer = new Promise<void>((resolve) => { answer = resolve; });
      const seen: { value?: number; status: string }[] = [];
      const stop = balances.watch(() => ACCOUNTS, NOW, (result) => seen.push({ value: result.accounts.get('a'), status: getBalanceStatus(result) }));
      await vi.waitFor(() => expect(seen).toHaveLength(1));
      return { ...context, balances, seen, stop, answer };
    }
    const pause = (ms = 120) => new Promise((resolve) => setTimeout(resolve, ms));

    it('shows what is on the device, saves nothing, and says nothing when the answer is the same', async () => {
      const { seen, stop, answer, store, direct } = await reopen();
      const value = direct('a', NOW);
      await pause();
      expect(seen).toEqual([{ value, status: 'current' }]);
      expect(store.saves).toEqual([]);
      answer();
      await pause();
      expect(seen).toEqual([{ value, status: 'current' }]);
      stop();
    });

    it('shows a saved balance without asking the server or reading and following the entries', async () => {
      const { balances, stop, entriesRepo, invoicesRepo, store, direct, entries } = await reopen(false);
      stop();
      const spies = [entriesRepo, invoicesRepo].flatMap((repo) => (['loadPeriod', 'walk', 'addUpdatedEventListenner'] as const).map((name) => vi.spyOn(repo, name)));
      const seen: unknown[] = [];
      const stopAgain = balances.watch(() => ACCOUNTS, NOW, (result) => seen.push([getBalanceStatus(result), result.accounts.get('a')]));
      await pause();
      expect(seen).toEqual([['current', direct('a', NOW)]]);
      expect(spies.flatMap((spy) => spy.mock.calls)).toEqual([]);
      const added = entry('a', 100, new Date(2026, 5, 9));
      entries.push(added);
      store.change([added]);
      entriesRepo.answer = Promise.resolve();
      await vi.waitFor(() => expect(seen.at(-1)).toEqual(['current', direct('a', NOW)]));
      expect(spies[2]).not.toHaveBeenCalled();
      stopAgain();
    });

    it('never goes back to what was asked before a change', async () => {
      const { seen, stop, answer, store, entries, direct } = await reopen();
      const old = direct('a', NOW);
      const added = entry('a', 100, new Date(2026, 5, 9));
      entries.push(added);
      store.change([added]);
      // The answer to the first question arrives right after the change
      answer();
      await vi.waitFor(() => expect(seen.at(-1)).toEqual({ value: old + 100, status: 'current' }));
      await pause();
      expect(seen.map(({ value }) => value).slice(1).every((value) => value === old + 100)).toBe(true);
      stop();
    });

    it('drops an answer computed before a change that was told meanwhile', async () => {
      const { stop, store, entries, balances, direct } = await reopen();
      stop();
      const old = { accounts: new Map(ACCOUNTS.map((id) => [id, direct(id, NOW)])), complete: true };
      let finish = () => {};
      vi.spyOn(balances, 'load')
        .mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve(old); }))
        .mockImplementation(async () => ({ accounts: new Map(ACCOUNTS.map((id) => [id, direct(id, NOW)])), complete: true }));
      // Only the answers of the server
      vi.spyOn(balances as any, 'computeAndRemember').mockResolvedValue({ accounts: new Map(), complete: false, isKept: false });
      const seen: (number | undefined)[] = [];
      const stopAgain = balances.watch(() => ACCOUNTS, NOW, (result) => seen.push(result.accounts.get('a')));
      await vi.waitFor(() => expect(balances.load).toHaveBeenCalled());
      const added = entry('a', 100, new Date(2026, 5, 9));
      entries.push(added);
      store.change([added]);
      seen.length = 0;
      finish();
      await vi.waitFor(() => expect(seen).toEqual([old.accounts.get('a')! + 100]));
      stopAgain();
    });

    it('goes on showing it when there is no answer, and does not make it the base of anything', async () => {
      const { seen, stop, answer, store, entriesRepo, balances, direct } = await reopen();
      entriesRepo.isUnanswered = true;
      answer();
      await pause();
      expect(seen).toEqual([{ value: direct('a', NOW), status: 'current' }]);
      expect(store.saves).toEqual([]);
      expect((balances as any).recent.size).toBe(0);
      stop();
    });

    it('shows a past month from its own saved balance, without its entries', async () => {
      const { balances, entriesRepo, direct } = await reopen();
      entriesRepo.forget();
      const past = new Date(2025, 8, 10);
      const seen: unknown[] = [];
      const stop = balances.watch(() => ACCOUNTS, past, (result) => seen.push([getBalanceStatus(result), result.accounts.get('a')]));
      await vi.waitFor(() => expect(seen[0]).toEqual(['current', direct('a', past)]));
      stop();
    });

    it.each([
      ['a month to be summed was never downloaded', (context: any) => {
        context.entriesRepo.forget();
        delete context.store.balances.a['2026-06'];
      }],
      ['no saved balance is valid', (context: any) => { context.store.change([{ accountId: 'a' }]); }],
    ])('shows nothing when %s', async (_, prepare) => {
      const before = setup({ entries: history() });
      await before.load();
      const context = setup({ entries: before.entries, store: before.store });
      await context.load();
      prepare(context);
      context.entriesRepo.answer = new Promise(() => {});
      const seen: unknown[] = [];
      const balances = new BalanceService(
        { getCache: () => context.accounts, getLocalById: () => undefined, addUpdatedEventListenner: () => () => undefined } as any,
        context.entriesRepo, context.invoicesRepo, context.store, context.period
      );
      const stop = balances.watch(() => ACCOUNTS, NOW, (result) => seen.push(result));
      await pause();
      expect(seen).toEqual([]);
      stop();
    });
  });

  it('never leaves a month without the ones before it', async () => {
    const context = setup({ entries: history() });
    const saved = () => Object.keys(context.store.balances.a).sort();
    await context.load();
    const all = saved();
    const change = (month: number) => {
      const changed = entry('a', 11, new Date(2026, month - 1, 5));
      context.entries.push(changed);
      context.store.change([changed]);
    };
    // Part of them was discarded, and a later one is asked
    change(3);
    expectDirect(context, (await context.load()).accounts);
    expect(saved()).toEqual(all);
    // An older one is asked first, and then the last one
    change(2);
    const march = new Date(2026, 2, 10);
    expectDirect(context, (await context.load(march)).accounts, march);
    expect(saved()).toEqual(all.filter((month) => month <= '2026-03'));
    expectDirect(context, (await context.load()).accounts);
    expect(saved()).toEqual(all);

    // The first ones could not be saved
    change(2);
    const { save } = context.store;
    context.store.save = async () => false;
    await context.load(march);
    context.store.save = save;
    expectDirect(context, (await context.load()).accounts);
    expect(saved()).toEqual(all);
    for (const month of all) {
      const date = new Date(Number(month.slice(0, 4)), Number(month.slice(5)) - 1, 15);
      expect(context.store.balances.a[month]).toBe(context.direct('a', date) * 1000);
    }
  });

  it('brings the current month behind the screen, to sum what is changed offline later', async () => {
    vi.useFakeTimers({ now: NOW });
    try {
      const before = setup({ entries: [...history(), entry('a', 7, new Date(2026, 5, 3))] });
      before.load();
      await vi.advanceTimersByTimeAsync(100);
      const context = setup({ entries: before.entries, store: before.store });
      const seen: Balances[] = [];
      const stop = context.balances.watch(() => ACCOUNTS, undefined, (result) => seen.push(result));
      await vi.advanceTimersByTimeAsync(100);
      expect(context.entriesRepo.serverReads).toEqual([before.entries.at(-1)]);
      expect(context.entriesRepo.getCache()).toEqual([]);

      context.store.online = context.entriesRepo.online = context.invoicesRepo.online = false;
      const added = entry('a', 100, NOW);
      context.entries.push(added);
      context.store.change([added]);
      await vi.advanceTimersByTimeAsync(100);
      expect(seen.map(({ accounts, complete }) => [accounts.get('a'), complete])).toEqual([[context.direct('a', NOW) - 100, true], [context.direct('a', NOW), true]]);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the next month when the current one ends with the screen open', async () => {
    vi.useFakeTimers({ now: new Date(2026, 5, 30, 23, 59) });
    try {
      const context = setup({ entries: [...history(), entry('a', 9, new Date(2026, 6, 1, 12))] });
      const seen: (number | undefined)[] = [];
      const stop = context.balances.watch(() => ACCOUNTS, undefined, ({ accounts }) => seen.push(accounts.get('a')));
      await vi.advanceTimersByTimeAsync(1000);
      expect(seen).toEqual([context.direct('a', NOW)]);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(seen).toEqual([context.direct('a', NOW), context.direct('a', new Date(2026, 6, 1))]);
      expect(Object.keys(context.store.balances.a)).toContain('2026-07');
      stop();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('restarts when the financial month changes', async () => {
    const period = new FinancialMonthPeriod(1);
    const context = setup({ entries: history(), period });
    await context.load();
    period.setConfig({ cutOffDay: 12 });
    expectDirect(context, (await context.load(new Date(2026, 5, 11))).accounts, new Date(2026, 5, 11));
  });

  it('puts the last days of every month in exactly one financial month', () => {
    for (let day = 1; day <= 28; day++) {
      for (const mode of ['start', 'next'] as const) {
        const period = new FinancialMonthPeriod(day, mode);
        for (let offset = 0; offset < 800; offset++) {
          const date = new Date(2027, 0, 1 + offset, 23, 59, 59, 999);
          const month = period.getMonthForDate(date);
          const { start, end } = period.getMonthPeriod(month);
          expect(date >= start && date <= end).toBe(true);
          expect(+period.getMonthPeriod(month.plusOneMonth()).start).toBe(+end + 1);
        }
      }
    }
    // Days that short months do not have are not accepted
    [29, 30, 31].forEach((day) => expect(() => new FinancialMonthPeriod(day)).toThrow());
  });

  it('sums the timeline without the entries of archived accounts', async () => {
    const context = setup({ entries: [entry('a', 5, NOW), entry('b', 7, NOW), entry('c', 9, NOW)] });
    context.accounts[1].archived = true;
    context.accounts[2]._deletedAt = NOW;
    const { accounts } = await context.load();
    expect(context.balances.sumTimeline(accounts)).toBe(5 + 10.1 + 9);
  });

  it('shows the last balances at once when a screen is opened again, unless something changed', async () => {
    const context = setup({ entries: history() });
    const { balances, store, accounts, entries } = context;
    const open = () => {
      const seen: number[] = [];
      const stop = balances.watch(() => ACCOUNTS, NOW, (result) => seen.push(result.accounts.get('a')!));
      return { seen, stop };
    };
    const first = open();
    expect(first.seen).toEqual([]);
    await vi.waitFor(() => expect(first.seen).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 200));
    first.stop();

    accounts[0].initialBalance = 5;
    const second = open();
    expect(second.seen).toEqual([first.seen[0] + 5]);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(second.seen).toHaveLength(1);
    second.stop();
    accounts[0].initialBalance = 0;

    const past = entry('a', 4, new Date(2025, 3, 3));
    entries.push(past);
    store.change([past]);
    const third = open();
    expect(third.seen).toEqual([]);
    await vi.waitFor(() => expect(third.seen).toEqual([context.direct('a', NOW)]));
    third.stop();
  });

  it('watches the changes and stops without leaving listeners', async () => {
    const context = setup({ entries: history() });
    const before = context.store.listeners;
    const seen: number[] = [];
    const stop = context.balances.watch(() => ACCOUNTS, NOW, ({ accounts }) => seen.push(accounts.get('a')!));
    await vi.waitFor(() => expect(seen.length).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 200));
    const settled = seen.length;
    expect(settled).toBeLessThanOrEqual(2);

    const added = entry('a', 30, new Date(2026, 5, 2));
    context.entries.push(added);
    context.store.change([added]);
    await vi.waitFor(() => expect(seen.at(-1)).toBe(context.direct('a', NOW)));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(seen.length).toBe(settled + 1);
    stop();
    expect(context.store.listeners).toBe(before);
  });

  // Every zone and every closing day with both modes
  const SETTINGS = [
    ['America/Sao_Paulo', 1, 'start'], ['America/Sao_Paulo', 28, 'next'], ['UTC', 10, 'start'],
    ['UTC', 1, 'next'], ['Asia/Tokyo', 28, 'start'], ['Asia/Tokyo', 10, 'next'],
  ] as const;
  it.each(SETTINGS)('equals the direct sum after every random change on two devices (%s, day %i, %s)', async (zone, day, mode) => {
    process.env.TZ = zone;
    let state = zone.length * 7919 + day * 31 + mode.length;
    const next = () => (state = (state * 16807) % 2147483647) / 2147483647;
    const pick = <T,>(items: T[]) => items[Math.floor(next() * items.length)];
    const randomDate = () => (next() < 0.5
      ? new Date(2025, 0, 1, 0, Math.floor(next() * 530 * 24 * 60))
      : new Date(2025, Math.floor(next() * 17), pick([1, day]), 0, Math.floor((next() - 0.5) * 120)));
    const value = () => Math.round((next() - 0.5) * 200000) / 100;

    const period = new FinancialMonthPeriod(day, mode);
    const entries: AccountsRegistry[] = [];
    const invoices: CreditCardInvoice[] = [];
    const store = new FakeBalanceCache(period);
    const devices = [setup({ entries, invoices, period, store }), setup({ entries, invoices, period, store })];

    for (let step = 0; step < 60; step++) {
      const item = pick(entries);
      const action = item ? pick(['create', 'edit', 'pay', 'date', 'account', 'transfer', 'invoice', 'delete']) : 'create';
      const before = item && { accountId: item.accountId, date: item.date };
      if (action === 'create') {
        entries.push(entry(pick(ACCOUNTS), value(), randomDate(), next() > 0.2));
        store.change(entries.slice(-1));
      } else if (action === 'transfer') {
        const [sourceAccountId, targetAccountId] = pick([['a', 'b'], ['b', 'c'], ['c', 'a']]);
        const legs = new TransferTransaction('', { transferId: '', sourceAccountId, targetAccountId }, '', randomDate(), '', Math.abs(value())).toTuple();
        entries.push(...legs);
        store.change(legs);
      } else if (action === 'invoice') {
        invoices.push(invoice(pick(ACCOUNTS), Math.abs(value()), randomDate()));
        store.change([{ accountId: invoices.at(-1)!.paymentAccountId!, date: invoices.at(-1)!.paymentDate }]);
      } else {
        if (action === 'edit') item.value = value();
        if (action === 'pay') item.paid = !item.paid;
        if (action === 'date') item.date = randomDate();
        if (action === 'account') item.accountId = pick(ACCOUNTS);
        if (action === 'delete') entries.splice(entries.indexOf(item), 1);
        store.change([before, item]);
      }
      store.online = next() > 0.2;
      for (const device of devices) {
        const date = pick([NOW, randomDate()]);
        expectDirect(device, (await device.load(date)).accounts, date);
      }
    }
    expect(store.saves.length).toBeGreaterThan(0);
  });
});
