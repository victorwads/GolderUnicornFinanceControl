import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { webcrypto } from "crypto";
import { FakeFirestore } from "./testing/fakeFirestore";

const holder = vi.hoisted(() => ({ fake: null as any }));
vi.mock("firebase/firestore", async (original) => {
  const api = new Proxy({} as any, { get: (_, name) => holder.fake.api[name] });
  const names = ["getFirestore", "collection", "doc", "where", "or", "query", "getDocs", "getDocsFromCache", "getDoc",
    "getDocFromCache", "getCountFromServer", "setDoc", "deleteDoc", "writeBatch", "onSnapshot", "runTransaction"];
  return {
    ...(await original<object>()),
    ...Object.fromEntries(names.map((name) => [name, (...args: any[]) => api[name](...args)])),
  };
});
vi.mock("./ResourcesUseRepositoryShared", () => ({ addResourceUse: vi.fn() }));

import UserRepository from "./UserRepository";
import { readLocalFinancialMonth } from "./financialMonth";
import Encryptor from "../crypt/Encryptor";

const USER = "Users/u";
let fake: FakeFirestore;
let encryptor: Encryptor;
let user: UserRepository;
const deleteAll = vi.fn(async () => {});
const saved = async () => encryptor.decrypt(fake.server.get(USER)!);

/** The storage is of the device; the server is the same. */
async function openDevice(day?: number) {
  localStorage.clear();
  if (day) localStorage.setItem("guapp_financeDay", String(day));
  user = new UserRepository();
  user.config(encryptor);
  user.setBalanceCache({ deleteAll } as any);
  await user.reset("u");
}

beforeEach(async () => {
  if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
  Object.defineProperty(navigator, "onLine", { value: true, configurable: true });
  fake = holder.fake = new FakeFirestore();
  encryptor = new Encryptor(1);
  await encryptor.initWithPass("password");
  fake.remoteSet(USER, await encryptor.encrypt({ onboardingDone: true }));
  deleteAll.mockClear();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("financial month of the person", () => {
  it("comes from the first device and is adopted by the others", async () => {
    await openDevice(15);
    expect(await user.getFinancialMonth()).toMatchObject({ day: 15, mode: "start" });
    expect(await saved()).toMatchObject({ onboardingDone: true, financeDay: 15, financeMode: "start" });
    await openDevice(3);
    expect(await user.getFinancialMonth()).toMatchObject({ day: 15 });
    expect(readLocalFinancialMonth().day).toBe(15);
  });

  it("changes on the server first, then here, and erases the balances", async () => {
    await openDevice(15);
    await user.getFinancialMonth();
    await user.setFinancialMonth({ day: 14, mode: "next" });
    expect(await saved()).toMatchObject({ financeDay: 14, financeMode: "next" });
    expect(readLocalFinancialMonth()).toMatchObject({ day: 14, mode: "next" });
    expect(deleteAll).toHaveBeenCalledTimes(1);
  });

  it("changes nothing when the server refuses or does not answer", async () => {
    await openDevice(15);
    await user.getFinancialMonth();
    fake.writeError = new Error("permission-denied");
    await expect(user.setFinancialMonth({ day: 14, mode: "start" })).rejects.toThrow("permission-denied");
    fake.api.runTransaction = () => new Promise(() => {});
    vi.useFakeTimers();
    const change = user.setFinancialMonth({ day: 14, mode: "start" });
    const rejection = expect(change).rejects.toThrow("did not confirm");
    await vi.advanceTimersByTimeAsync(11_000);
    await rejection;
    expect(readLocalFinancialMonth().day).toBe(15);
    expect(deleteAll).not.toHaveBeenCalled();
    await expect(user.setFinancialMonth({ day: 31, mode: "start" })).rejects.toThrow("Invalid");
  });

  it("erases the balances later when that was interrupted", async () => {
    await openDevice(15);
    await user.getFinancialMonth();
    deleteAll.mockRejectedValueOnce(new Error("closed"));
    await user.setFinancialMonth({ day: 14, mode: "start" });
    await user.getFinancialMonth();
    expect(deleteAll).toHaveBeenCalledTimes(2);
    await user.getFinancialMonth();
    expect(deleteAll).toHaveBeenCalledTimes(2);
  });
});
