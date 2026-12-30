import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeFirestore } from "./testing/fakeFirestore";

const holder = vi.hoisted(() => ({ fake: null as any }));
vi.mock("firebase/firestore", async (original) => {
  const api = new Proxy({} as any, { get: (_, name) => holder.fake.api[name] });
  const names = ["getFirestore", "collection", "doc", "where", "query", "orderBy", "limit", "startAfter", "getDocs",
    "getDocsFromCache", "getDoc", "getDocFromCache", "getCountFromServer", "setDoc", "writeBatch", "onSnapshot"];
  return {
    ...(await original<object>()),
    ...Object.fromEntries(names.map((name) => [name, (...args: any[]) => api[name](...args)])),
  };
});
vi.mock("./ResourcesUseRepositoryShared", () => ({ addResourceUse: vi.fn() }));
vi.mock("@repositories", () => ({ default: vi.fn() }));

import type { Repositories } from "@repositories";
import AiCallsRepository from "./AiCallsRepository";
import { ensureMonthlyLimit, getCurrentMonthAiCostBRL } from "../../features/assistant/costControl";
import { AiCallContext } from "../models/AiCallContext";

const NOW = new Date(2026, 4, 20, 12);
const MINUTE = 60 * 1000;
const THIS_MONTH = 30;
const OLDER = 20;

let fake: FakeFirestore;
let repository: AiCallsRepository;
let repositories: Repositories;

const conversation = (id: string, updatedAt: Date) => fake.remoteSet(`Users/u/AiCalls/${id}`, {
  model: "gpt-5.4", version: 2, history: [], tokens: { input: 1000, output: 0 }, _updatedAt: updatedAt,
});
/** new00 is the newest, then the older ones, one per minute and then one per day of April. */
function seed() {
  for (let i = 0; i < THIS_MONTH; i++) conversation(`new${String(i).padStart(2, "0")}`, new Date(NOW.getTime() - (i + 10) * MINUTE));
  for (let i = 0; i < OLDER; i++) conversation(`old${String(i).padStart(2, "0")}`, new Date(2026, 3, 28 - i));
}
const reads = () => fake.serverReads.splice(0);
const cost = () => getCurrentMonthAiCostBRL(repositories);
const oneCost = () => new AiCallContext("x", "gpt-5.4", "gpt-5.4", "openai", [], [], [], null, null, undefined, null,
  { input: 1000, cachedInput: 0, output: 0 }).getCostBRL();

async function open() {
  const opened = new AiCallsRepository();
  await opened.reset("u");
  return opened;
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  fake = holder.fake = new FakeFirestore();
  seed();
  repository = await open();
  repositories = { aiCalls: repository } as unknown as Repositories;
});
afterEach(() => { vi.useRealTimers(); });

describe("reads of the AI conversations", () => {
  it("reads nothing when opened and never the whole collection", async () => {
    await repository.waitUntilReady();
    const stop = repository.addUpdatedEventListenner(() => {});
    await new Promise((resolve) => setTimeout(resolve, 5));
    fake.push();

    expect(repository.isReady).toBe(true);
    expect(reads()).toEqual([]);
    expect(fake.wholeReads).toEqual([]);
    expect(fake.listenerReads).toBe(0);
    stop();
  });

  it("checks the spending limit at every step reading this month once", async () => {
    for (let step = 0; step < 5; step++) await ensureMonthlyLimit(repositories);

    expect(reads()).toEqual([THIS_MONTH]);
    expect(await cost()).toBeCloseTo(THIS_MONTH * oneCost());
  });

  it("later reads only what another device changed", async () => {
    await cost();
    reads();
    vi.setSystemTime(new Date(NOW.getTime() + 6 * MINUTE));
    conversation("elsewhere", new Date());

    expect(await cost()).toBeCloseTo((THIS_MONTH + 1) * oneCost());
    expect(reads()).toEqual([1]);
    expect(fake.wholeReads).toEqual([]);
  });

  it("counts a conversation of last month that was continued", async () => {
    await cost();
    const old = (await repository.loadById("old00"))!;
    await repository.set(old, true);

    expect(await cost()).toBeCloseTo((THIS_MONTH + 1) * oneCost());
  });

  it("asks the server again when only the device answered", async () => {
    fake.online = false;
    expect(await cost()).toBe(0);
    fake.online = true;

    expect(await cost()).toBeCloseTo(THIS_MONTH * oneCost());
    expect(reads()).toEqual([THIS_MONTH]);
  });

  it("reads the history one page at a time, and each page once", async () => {
    let history = await repository.loadHistory();
    expect([history.items.length, history.hasMore, reads()]).toEqual([20, true, [21]]);

    history = await repository.loadHistory();
    expect([history.items.length, reads()]).toEqual([20, []]);

    history = await repository.loadHistory({ more: true });
    expect([history.items.length, history.hasMore, reads()]).toEqual([40, true, [21]]);

    history = await repository.loadHistory({ more: true });
    expect([history.items.length, history.hasMore, reads()]).toEqual([THIS_MONTH + OLDER, false, [10]]);
    expect(new Set(history.items.map(({ id }) => id)).size).toBe(THIS_MONTH + OLDER);

    await repository.loadHistory({ more: true });
    expect(reads()).toEqual([]);
  });

  it("opens an old conversation alone, without leaving a gap in the history", async () => {
    await repository.loadHistory();
    reads();

    expect((await repository.loadById("old19"))?.id).toBe("old19");
    expect(await repository.loadById("nothing")).toBeUndefined();
    expect(reads()).toEqual([]);
    expect(repository.getHistory().items.map(({ id }) => id)).not.toContain("old19");
  });

  it("tells an absent conversation from one it cannot ask about", async () => {
    await repository.loadHistory();
    fake.online = false;

    expect(await repository.loadById("old19")).toBeNull();
    expect((await repository.loadById("new00"))?.id).toBe("new00");
    fake.online = true;
    expect(await repository.loadById("nothing")).toBeUndefined();
  });

  it("removes also the conversations that were never loaded", async () => {
    await repository.deleteAll();

    expect([...fake.server.keys()]).toEqual(["Users/u/AiCalls/_wiped"]);
    expect(repository.getHistory()).toEqual({ items: [], hasMore: false });
  });
});
