import { beforeEach, describe, expect, it, vi } from "vitest";

const analytics = vi.hoisted(() => ({ isSupported: vi.fn(), getAnalytics: vi.fn() }));
vi.mock("firebase/analytics", () => analytics);
// The module is loaded once per test, and the real one can only start once
vi.mock("firebase/firestore", () => ({
  CACHE_SIZE_UNLIMITED: -1, initializeFirestore: vi.fn(), persistentLocalCache: vi.fn(), persistentMultipleTabManager: vi.fn(),
}));

describe("analytics", () => {
  beforeEach(() => {
    vi.resetModules();
    analytics.getAnalytics.mockReset();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  const load = async () => {
    const { app } = await import("./google-services");
    await new Promise((resolve) => setTimeout(resolve));
    return app;
  };

  it("starts with the app where it is supported", async () => {
    analytics.isSupported.mockResolvedValue(true);
    expect(analytics.getAnalytics).not.toHaveBeenCalled();
    const app = await load();
    expect(analytics.getAnalytics).toHaveBeenCalledExactlyOnceWith(app);
  });

  it.each([
    ["not supported", () => analytics.isSupported.mockResolvedValue(false)],
    ["not possible to tell", () => analytics.isSupported.mockRejectedValue(new Error("no window"))],
  ])("does not start, or fail, when it is %s", async (_, setup) => {
    setup();
    await load();
    expect(analytics.getAnalytics).not.toHaveBeenCalled();
  });
});
