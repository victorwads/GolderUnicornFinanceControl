import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { webcrypto } from "crypto";
import { FakeFirestore } from "./testing/fakeFirestore";

const holder = vi.hoisted(() => ({ fake: null as any }));
vi.mock("firebase/firestore", async (original) => {
  const api = new Proxy({} as any, { get: (_, name) => holder.fake.api[name] });
  const names = ["getFirestore", "collection", "doc", "where", "or", "query", "getDocs", "getDocsFromCache", "getDoc",
    "getDocFromCache", "getCountFromServer", "setDoc", "deleteDoc", "writeBatch", "onSnapshot",
    "orderBy", "limit", "addDoc", "runTransaction", "and"];
  return {
    ...(await original<object>()),
    ...Object.fromEntries(names.map((name) => [name, (...args: any[]) => api[name](...args)])),
  };
});
vi.mock("firebase/functions", () => ({
  httpsCallable: () => async (data: any) => {
    if (navigator.onLine === false) throw new Error("internal");
    return { data: { token: `token:${data.secretHash}` } };
  },
}));
vi.mock("@configs", () => ({ functions: {}, getCurrentUser: () => null }));

import getRepositories, { clearRepositories, getEncryptor, resetRepositories } from "./index";
import CryptoPassRepository from "./CryptoPassRepository";
import Encryptor from "../crypt/Encryptor";

const UID = "user-1";
const USER = `Users/${UID}`;
const ACCOUNT = `${USER}/Accounts/a`;
const account = { name: "Conta", initialBalance: 2.01, _updatedAt: new Date() };
const REFUSED = "Senha de criptografia inválida.";

let fake: FakeFirestore;

async function encryptorFor(pass: string, version: number | true = 1) {
  const encryptor = new Encryptor(version);
  await encryptor.initWithPass(pass);
  return encryptor;
}

/** An account whose documents are all encrypted with `pass`. */
async function seedAccount(pass: string, fullyMigrated: boolean | undefined) {
  const encryptor = await encryptorFor(pass);
  const { hex } = await Encryptor.createHash(pass);
  fake.remoteSet(USER, await encryptor.encrypt({ privateHash: hex, ...(fullyMigrated === undefined ? {} : { fullyMigrated }) }));
  fake.remoteSet(ACCOUNT, await encryptor.encrypt(account));
}

const readAccount = async (pass: string) => (await encryptorFor(pass)).decrypt(fake.server.get(ACCOUNT)!);
const readUser = async (pass: string) => (await encryptorFor(pass)).decrypt(fake.server.get(USER)!);
const unlock = (pass: string) => new CryptoPassRepository(UID).initSession(pass);
const serverState = () => new Map([...fake.server].filter(([path]) => path.startsWith("Users/")));

beforeEach(async () => {
  if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
  localStorage.clear();
  sessionStorage.clear();
  fake = holder.fake = new FakeFirestore();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  clearRepositories();
  await resetRepositories(UID);
});
afterEach(() => { vi.restoreAllMocks(); });

describe("unlocking with a password", () => {
  it.each([true, false, undefined])("refuses every wrong password and writes nothing (fullyMigrated: %s)", async (migrated) => {
    await seedAccount("right password", migrated);
    const before = serverState();
    for (let i = 0; i < 100; i++) await expect(unlock(`wrong ${i}`)).rejects.toThrow(REFUSED);

    expect(serverState()).toEqual(before);
    expect(sessionStorage).toHaveLength(0);
    expect(localStorage.getItem(`guapp_crypto.token.${UID}`)).toBeNull();
    // The refused key is not active either
    await expect(getEncryptor().encrypt({ name: "x" })).rejects.toThrow("not initialized");
  });

  it("stores the token when the connection is back, unless the account was left", async () => {
    const TOKEN = `guapp_crypto.token.${UID}`;
    await seedAccount("right password", true);
    Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
    await unlock("right password");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(localStorage.getItem(TOKEN)).toBeNull();

    Object.defineProperty(navigator, "onLine", { value: true, configurable: true });
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(localStorage.getItem(TOKEN)).toContain("token:"));

    localStorage.removeItem(TOKEN);
    await new CryptoPassRepository(UID).saveToken(await Encryptor.createHash("another"));
    expect(localStorage.getItem(TOKEN)).toBeNull();
  });

  it("accepts the right password after a wrong one", async () => {
    await seedAccount("right password", true);
    await expect(unlock("wrong")).rejects.toThrow(REFUSED);
    await unlock("right password");
    const [loaded] = await getRepositories().accounts.getAll();
    expect(loaded).toMatchObject({ name: "Conta", initialBalance: 2.01 });
    expect(fake.batches).toEqual([]);
  });

  it("creates the password of a new account and encrypts what exists", async () => {
    fake.remoteSet(ACCOUNT, account);
    await unlock("new password");
    expect(await readUser("new password")).toMatchObject({ fullyMigrated: true });
    expect(await readAccount("new password")).toMatchObject({ name: "Conta", initialBalance: 2.01 });
  });

  it("does not take an offline answer as a new account", async () => {
    fake.online = false;
    await expect(unlock("any password")).rejects.toThrow("Sem conexão");
    expect(fake.local.size).toBe(0);
  });

  it("resumes an interrupted migration, reading documents still under the old key", async () => {
    await seedAccount("right password", false);
    const legacy = await encryptorFor(UID, true);
    fake.remoteSet(`${USER}/Accounts/old`, await legacy.encrypt({ name: "Antiga", initialBalance: 100.5, _updatedAt: new Date() }));
    fake.remoteSet(`${USER}/Accounts/deleted`, await legacy.encrypt({ name: "Excluída", _deletedAt: new Date(), _updatedAt: new Date() }));

    await unlock("right password");

    const encryptor = await encryptorFor("right password");
    expect(await encryptor.decrypt(fake.server.get(`${USER}/Accounts/old`)!)).toMatchObject({ name: "Antiga", initialBalance: 100.5 });
    expect(await encryptor.decrypt(fake.server.get(`${USER}/Accounts/deleted`)!)).toMatchObject({ name: "Excluída" });
    expect(await readAccount("right password")).toMatchObject({ name: "Conta", initialBalance: 2.01 });
    expect(await readUser("right password")).toMatchObject({ fullyMigrated: true });
  });

  it("enters even if the migration fails, and leaves it to be resumed", async () => {
    await seedAccount("right password", false);
    vi.spyOn(getRepositories().accounts, "reencrypt").mockRejectedValueOnce(new Error("unavailable"));
    await unlock("right password");
    expect(await readUser("right password")).toMatchObject({ fullyMigrated: false });
    await unlock("right password");
    expect(await readUser("right password")).toMatchObject({ fullyMigrated: true });
  });

  it("reads documents still under the old key when the app opens with the saved password", async () => {
    await seedAccount("right password", true);
    const legacy = await encryptorFor(UID, true);
    fake.remoteSet(`${USER}/Accounts/old`, await legacy.encrypt({ name: "Antiga", initialBalance: 100.5, _updatedAt: new Date() }));
    clearRepositories();
    const { accounts } = await resetRepositories(UID, await Encryptor.createHash("right password"));
    await accounts.waitUntilReady();
    expect(accounts.getLocalById("old")).toMatchObject({ name: "Antiga", initialBalance: 100.5 });
  });

  it("enters offline before the migration is finished", async () => {
    await seedAccount("right password", false);
    await getRepositories().user.getUserData();
    await getRepositories().accounts.getAll().catch(() => {});
    fake.online = false;
    Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
    await unlock("right password");
    Object.defineProperty(navigator, "onLine", { value: true, configurable: true });
    expect(await readUser("right password")).toMatchObject({ fullyMigrated: false });
  });

  it("keeps what is edited while the migration runs", async () => {
    await seedAccount("right password", false);
    const legacy = await encryptorFor(UID, true);
    for (let i = 0; i < 150; i++) {
      const content = { name: `Conta ${i}`, initialBalance: i, _updatedAt: new Date() };
      fake.remoteSet(`${USER}/Accounts/x${String(i).padStart(3, "0")}`, await legacy.encrypt(content));
    }
    const { accounts } = getRepositories();
    const reencrypt = accounts.reencrypt.bind(accounts);
    vi.spyOn(accounts, "reencrypt").mockImplementation(async (ids, onProgress) => {
      let edited = false;
      return reencrypt(ids, async (done) => { onProgress?.(done); if (!edited) { edited = true; await edit(); } });
    });
    const edit = () => accounts.set({ id: "x140", name: "Editada", initialBalance: 999 } as any, true);

    await unlock("right password");
    await vi.waitFor(async () => {
      const stored = await (await encryptorFor("right password")).decrypt(fake.server.get(`${USER}/Accounts/x140`)!);
      expect(stored).toMatchObject({ name: "Editada", initialBalance: 999 });
    });
    expect([...fake.server].filter(([path, data]) => path.includes("/Accounts/") && data.encrypted !== 1)).toEqual([]);
  });

  it("leaves a document of an unknown key untouched while migrating", async () => {
    await seedAccount("right password", false);
    const path = `${USER}/Accounts/foreign`;
    fake.remoteSet(path, await (await encryptorFor("lost password")).encrypt({ name: "x", _updatedAt: new Date() }));
    const before = fake.server.get(path);
    await unlock("right password");
    expect(fake.server.get(path)).toBe(before);
  });

  it("never migrates with a hash that is not the stored one", async () => {
    await seedAccount("right password", true);
    const before = serverState();
    await expect(new CryptoPassRepository(UID).updateEncryption(await Encryptor.createHash("wrong"))).rejects.toThrow(REFUSED);
    expect(serverState()).toEqual(before);
  });
});
