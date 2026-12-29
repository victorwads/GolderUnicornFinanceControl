import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Account, AccountsRegistry, CreditCardInvoice, RegistryType, TransferTransaction } from '@models';
import FinancialMonthPeriod from '@utils/FinancialMonthPeriod';
import { BalanceService, getBalanceStatus } from './BalanceService';
import { FakePeriodRepository, FakeSnapshotStore } from './testing/fakePeriodData';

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
function setup({ entries = [], invoices = [], period = new FinancialMonthPeriod(1), store = new FakeSnapshotStore(period) }: {
  entries?: AccountsRegistry[]; invoices?: CreditCardInvoice[]; period?: FinancialMonthPeriod; store?: FakeSnapshotStore;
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

  it('asks a server that keeps refusing less and less often, and at once after reconnecting', async () => {
    vi.useFakeTimers({ now: NOW });
    try {
      const { balances } = setup({});
      const load = vi.spyOn(balances, 'load').mockResolvedValue({ accounts: new Map(), complete: false });
      const stop = balances.watch(() => ACCOUNTS, NOW, () => undefined);
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      // 0, 15 s, 45 s, 1:45, 3:45, 7:45 and then every 5 minutes; every 15 s it would be 241
      expect(load).toHaveBeenCalledTimes(16);
      window.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(20_000);
      expect(load).toHaveBeenCalledTimes(18);
      stop();
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      expect(load).toHaveBeenCalledTimes(18);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads the whole history only once, and saves every closed month', async () => {
    const current = entry('a', 7, new Date(2026, 5, 3));
    const context = setup({ entries: [...history(), current] });
    expectDirect(context, (await context.load()).accounts);
    expect(context.entriesRepo.walks).toBe(1);
    expect(Object.keys(context.store.balances.a)).toHaveLength(25);
    expect(context.store.balances.a['2026-06']).toBeUndefined();

    context.entriesRepo.serverReads = [];
    await context.load();
    expect(context.entriesRepo.walks).toBe(1);
  });

  it('with saved balances, another device reads only the current month', async () => {
    const current = [entry('a', 7, new Date(2026, 5, 3)), entry('b', -3, new Date(2026, 5, 9))];
    const paid = invoice('a', 5, new Date(2026, 5, 4));
    const first = setup({ entries: [...history(), ...current], invoices: [invoice('b', 9, new Date(2025, 1, 4)), paid] });
    await first.load();

    const home = setup({ entries: first.entries, invoices: first.invoices, store: first.store });
    const { accounts, complete } = await home.load();
    expectDirect(home, accounts);
    expect(complete).toBe(true);
    expect(home.entriesRepo.serverReads).toEqual(current);
    expect(home.invoicesRepo.serverReads).toEqual([paid]);
    expect([...home.entriesRepo.loaded, ...home.invoicesRepo.loaded]).toEqual([...current, paid]);
    expect(home.entriesRepo.walks + home.invoicesRepo.walks).toBe(0);
    expect(home.store.saves).toHaveLength(ACCOUNTS.length);

    // And opening again reads nothing
    home.entriesRepo.serverReads = [];
    await home.load();
    expect(home.entriesRepo.serverReads).toEqual([]);
  });

  it('a closed month that is saved reads no entry', async () => {
    const context = setup({ entries: history() });
    await context.load();
    const other = setup({ entries: context.entries, store: context.store });
    expectDirect(other, (await other.load(new Date(2025, 2, 10))).accounts, new Date(2025, 2, 10));
    expect(other.entriesRepo.loaded.size).toBe(0);
  });

  it.each([true, false])('when the month turns, reads again only what the server does not confirm (confirmed: %s)', async (isConfirmed) => {
    const june = entry('a', 7, new Date(2026, 5, 3));
    const july = entry('a', 9, new Date(2026, 6, 1));
    const context = setup({ entries: [...history(), june] });
    await context.load();
    context.entries.push(july);
    context.store.change([july]);
    context.entriesRepo.serverReads = [];
    context.entriesRepo.confirmsLocal = isConfirmed;
    const now = new Date(2026, 6, 2);
    expectDirect(context, (await context.load(now, now)).accounts, now);
    expect(context.entriesRepo.serverReads).toEqual(isConfirmed ? [] : [june]);
    expect(context.store.balances.a['2026-06'].units).toBe(context.direct('a', NOW) * 1000);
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

  it('a new entry in the current month keeps every saved balance', async () => {
    const context = setup({ entries: history() });
    await context.load();
    const saves = context.store.saves.length;
    const added = entry('a', 30, NOW);
    context.entries.push(added);
    context.store.change([added]);
    context.entriesRepo.loaded.clear();
    expectDirect(context, (await context.load()).accounts);
    expect([...context.entriesRepo.loaded]).toEqual([added]);
    expect(context.store.saves).toHaveLength(saves);
  });

  it('reads the history once for screens that ask at the same time', async () => {
    const context = setup({ entries: history() });
    await Promise.all([context.load(), context.load(), context.load(new Date(2025, 1, 1))]);
    expect(context.entriesRepo.walks).toBe(1);
  });

  it.each(['offline', 'denied'])('%s, keeps the closed months in memory and saves nothing', async (problem) => {
    const context = setup({ entries: history() });
    if (problem === 'offline') context.store.online = false;
    else context.store.denied = true;
    expectDirect(context, (await context.load()).accounts);
    const added = entry('a', 30, NOW);
    context.entries.push(added);
    context.store.change([added]);
    expectDirect(context, (await context.load()).accounts);
    expect(context.entriesRepo.walks).toBe(1);
    expect(context.store.saves).toEqual([]);

    const past = entry('b', 4, new Date(2025, 3, 3));
    context.entries.push(past);
    context.store.change([past]);
    expectDirect(context, (await context.load()).accounts);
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

  it('discards balances that differ when the history is read for another reason', async () => {
    const context = setup({ entries: history() });
    await context.load();
    context.store.balances.a['2025-01'].units = 1;
    delete context.store.balances.b;
    const other = setup({ entries: context.entries, store: context.store });
    expectDirect(other, (await other.load()).accounts);
    expect(context.store.invalidated).toEqual(['a']);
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

  it('saves on the first opening, when the counters only arrive while it waits for them', async () => {
    const before = setup({ entries: history() });
    const { store } = before;
    store.change(before.entries);
    await before.load();
    const { changes, open } = store;
    for (const months of Object.values(store.balances)) delete months['2026-05'];

    const context = setup({ entries: before.entries, store });
    store.changes = {};
    store.open = async (ids) => {
      store.changes = changes;
      return open(ids);
    };
    expectDirect(context, (await context.load()).accounts);
    ACCOUNTS.forEach((id) => expect(Object.keys(store.balances[id])).toContain('2026-05'));
  });

  it('restarts when the financial month changes', async () => {
    const period = new FinancialMonthPeriod(1);
    const context = setup({ entries: history(), period });
    context.store.denied = true;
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
    const store = new FakeSnapshotStore(period);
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
    expect(store.invalidated).toEqual([]);
  });
});
