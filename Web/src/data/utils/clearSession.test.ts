import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  steps: [] as string[],
  pending: null as Promise<void> | null,
  counts: {} as Record<string, number>,
  blocked: false,
}));
vi.mock("firebase/firestore", () => ({
  getFirestore: () => ({}),
  waitForPendingWrites: () => mocks.pending ?? Promise.resolve(),
  terminate: async () => { mocks.steps.push("terminate"); },
  clearIndexedDbPersistence: () => {
    mocks.steps.push("clear");
    return mocks.blocked ? new Promise(() => {}) : Promise.resolve();
  },
}));
vi.mock("firebase/auth", () => ({ signOut: async () => { mocks.steps.push("signOut"); } }));
vi.mock("@configs", () => ({ app: {}, auth: {} }));
vi.mock("@services", () => ({ clearServices: () => {} }));
vi.mock("@repositories", () => ({
  default: () => Object.fromEntries(Object.entries(mocks.counts)
    .map(([name, count]) => [name, { countPendingWrites: async () => count }])),
  clearRepositories: () => {},
}));

import { clearSession } from "./clearSession";

const LEFT = ["terminate", "clear", "signOut", "reload"];
const originalLocation = window.location;
let confirm: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(mocks, { steps: [], pending: null, counts: { accounts: 0, resourcesUse: 0 }, blocked: false });
  confirm = vi.fn(() => false);
  window.confirm = confirm as any;
  Object.defineProperty(window, "location", { value: { reload: () => mocks.steps.push("reload") }, configurable: true });
  Object.defineProperty(navigator, "onLine", { value: true, configurable: true });
  localStorage.setItem("guapp_x", "1");
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  Object.defineProperty(window, "location", { value: originalLocation, configurable: true });
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function run(options?: any) {
  const result = clearSession(options);
  await vi.advanceTimersByTimeAsync(30_000);
  return result;
}

describe("clearSession", () => {
  it("leaves without asking when everything was sent", async () => {
    await expect(run()).resolves.toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    expect(mocks.steps).toEqual(LEFT);
    expect(localStorage).toHaveLength(0);
  });

  it("waits for changes that are still being sent", async () => {
    mocks.pending = new Promise((resolve) => setTimeout(resolve, 3000));
    mocks.counts.accounts = 2;
    await expect(run()).resolves.toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("tells how many changes would be lost and erases nothing when the person stays", async () => {
    Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
    mocks.pending = new Promise(() => {});
    mocks.counts = { accounts: 1, accountTransactions: 2, resourcesUse: 9 };
    await expect(run({ type: "click" })).resolves.toBe(false);
    expect(confirm.mock.calls[0][0]).toContain("3 alterações");
    expect(mocks.steps).toEqual([]);
    expect(localStorage.getItem("guapp_x")).toBe("1");
  });

  it("leaves with pending changes only after consent", async () => {
    mocks.pending = new Promise(() => {});
    mocks.counts.accounts = 1;
    confirm.mockReturnValue(true);
    await expect(run()).resolves.toBe(true);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(mocks.steps).toEqual(LEFT);
  });

  it("does not ask for usage statistics or in a deliberate deletion", async () => {
    mocks.pending = new Promise(() => {});
    mocks.counts.resourcesUse = 1;
    await expect(run()).resolves.toBe(true);
    mocks.counts.accounts = 5;
    await expect(run({ discardPending: true })).resolves.toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("does not hold the person when another tab blocks the cleaning", async () => {
    mocks.blocked = true;
    await expect(run()).resolves.toBe(true);
    expect(mocks.steps).toEqual(LEFT);
  });

  it("runs once when clicked twice", async () => {
    void clearSession();
    await run();
    expect(mocks.steps).toEqual(LEFT);
  });
});
