import { act, cleanup, configure, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { webcrypto } from "crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeFirestore } from "./data/repositories/testing/fakeFirestore";

const UID = "user-1";
const holder = vi.hoisted(() => ({ fake: null as any, user: { uid: "user-1" }, starts: 0, setUser: (_user: unknown) => {} }));
vi.mock("firebase/firestore", async (original) => {
  const names = ["getFirestore", "collection", "doc", "where", "or", "query", "getDocs", "getDocsFromCache", "getDoc",
    "getDocFromCache", "getCountFromServer", "setDoc", "deleteDoc", "writeBatch", "onSnapshot", "runTransaction", "and", "limit"];
  return {
    ...(await original<object>()),
    ...Object.fromEntries(names.map((name) => [name, (...args: any[]) => holder.fake.api[name](...args)])),
  };
});
vi.mock("firebase/functions", () => ({
  httpsCallable: (_: unknown, name: string) => async (data: any) => ({
    data: name === "cryptoPassEncrypt" ? { token: btoa(data.secretHash) } : { secretHash: atob(data.token) },
  }),
}));
vi.mock("firebase/auth", () => ({
  getAuth: () => ({}),
  onAuthStateChanged: (_: unknown, listener: (user: unknown) => void) => { holder.setUser = listener; return () => {}; },
}));
vi.mock("@configs", () => ({ functions: {}, getCurrentUser: () => holder.user, saveUser: () => {} }));
vi.mock("@services", () => ({ resetServices: () => { holder.starts++; }, clearServices: () => {} }));
vi.mock("@features/routes", () => ({ privateRouter: {}, publicRouter: {} }));
vi.mock("@utils/clearSession", () => ({ clearSession: () => {} }));
vi.mock("react-router-dom", () => ({ RouterProvider: () => <p>home</p> }));
vi.mock("@layouts/core/AppLoading", () => ({ default: () => <p>loading</p> }));
vi.mock("@layouts/auth/EncryptionSetup", () => ({
  default: ({ model }: any) => <form onSubmit={model.handleSubmit}>
    <p>setup: {model.step}</p>
    <input aria-label="password" value={model.password} onChange={(e) => model.setPassword(e.target.value)} />
    <input aria-label="confirm" value={model.confirmPassword} onChange={(e) => model.setConfirmPassword(e.target.value)} />
    <button type="submit">create</button>
    <button type="button" onClick={model.handleDownloadKey}>download</button>
    <button type="button" onClick={model.handleContinueAfterDownload}>continue</button>
  </form>,
}));
vi.mock("@layouts/auth/EncryptionUnlock", () => ({
  default: ({ model }: any) => <form onSubmit={model.handleSubmit}>
    <p>unlock</p>
    <input aria-label="password" value={model.password} onChange={(e) => model.setPassword(e.target.value)} />
    <button type="submit">open</button>
    <p>{model.error}</p>
  </form>,
}));

// Each load imports the whole application again, which is slow on a busy machine
configure({ asyncUtilTimeout: 10_000 });
vi.setConfig({ testTimeout: 30_000 });

const PASSWORD = "a long password";
const MARK = `guapp_crypto.backupPending.${UID}`;

/** Loads the page again: new modules and memory, same storage. */
async function load() {
  cleanup();
  vi.resetModules();
  const { default: App } = await import("./App");
  const { starts } = holder;
  await act(async () => { render(<App />); });
  // The start goes on after the first paint and must not leak into the next load
  await waitFor(() => expect(holder.starts).toBeGreaterThan(starts));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
}
const newTab = () => sessionStorage.clear();
const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
async function createPassword() {
  await screen.findByText("setup: password");
  fill("password", PASSWORD);
  fill("confirm", PASSWORD);
  fireEvent.click(screen.getByText("create"));
}
async function unlock(password: string) {
  await screen.findByText("unlock");
  fill("password", password);
  fireEvent.click(screen.getByText("open"));
}

beforeEach(() => {
  if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
  localStorage.clear();
  sessionStorage.clear();
  holder.fake = new FakeFirestore();
  URL.createObjectURL = () => "blob:key";
  URL.revokeObjectURL = () => {};
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  for (const method of ["log", "warn", "error"] as const) vi.spyOn(console, method).mockImplementation(() => {});
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("encryption key download", () => {
  it("is still required after a reload, until the key is downloaded", async () => {
    await load();
    await createPassword();
    await screen.findByText("setup: backup");

    await load();
    await screen.findByText("setup: backup");
    fireEvent.click(screen.getByText("continue"));
    expect(screen.queryByText("home")).toBeNull();

    fireEvent.click(screen.getByText("download"));
    await waitFor(() => expect(localStorage.getItem(MARK)).toBeNull());
    fireEvent.click(screen.getByText("continue"));
    await screen.findByText("home");

    await load();
    await screen.findByText("home");
  });

  it("stores only a mark, never the key", async () => {
    await load();
    await createPassword();
    await screen.findByText("setup: backup");
    expect(localStorage.getItem(MARK)).toBe("true");
    const secret = sessionStorage.getItem(`guapp_crypto.secretHash.${UID}`)!;
    expect(secret).toHaveLength(64);
    expect(JSON.stringify({ ...localStorage })).not.toContain(secret);
  });

  it("asks for the password first when the session was lost", async () => {
    await load();
    await createPassword();
    await screen.findByText("setup: backup");
    newTab();
    localStorage.removeItem(`guapp_crypto.token.${UID}`);

    await load();
    await unlock(PASSWORD);
    await screen.findByText("setup: backup");
  });

  it("returns to the key step in a new tab that recovers the key from the token", async () => {
    await load();
    await createPassword();
    await screen.findByText("setup: backup");
    newTab();
    await load();
    await screen.findByText("setup: backup");
  });

  it("starts the creation again when the page closed before the password was saved", async () => {
    await load();
    holder.fake.writeError = new Error("closed");
    await createPassword();
    await waitFor(() => expect(localStorage.getItem(MARK)).toBe("true"));
    expect(holder.fake.server.size).toBe(0);
    holder.fake.writeError = null;

    await load();
    await createPassword();
    await screen.findByText("setup: backup");
  });

  it("does not hold accounts that already had a password", async () => {
    const { default: Encryptor } = await import("./data/crypt/Encryptor");
    const encryptor = new Encryptor(1);
    await encryptor.initWithPass(PASSWORD);
    const { hex } = await Encryptor.createHash(PASSWORD);
    holder.fake.remoteSet(`Users/${UID}`, await encryptor.encrypt({ privateHash: hex, fullyMigrated: true }));

    await load();
    await unlock("wrong password");
    await screen.findByText("Senha de criptografia inválida.");
    await unlock(PASSWORD);
    await screen.findByText("home");
  });

  it("ignores the start of an account that was left before it finished", async () => {
    const { default: Encryptor } = await import("./data/crypt/Encryptor");
    for (const uid of [UID, "user-2"]) {
      const { hex } = await Encryptor.createHash(`password of ${uid}`);
      const encryptor = new Encryptor(1);
      await encryptor.initWithPass(`password of ${uid}`);
      holder.fake.remoteSet(`Users/${uid}`, await encryptor.encrypt({ privateHash: hex, fullyMigrated: true }));
      localStorage.setItem(`guapp_crypto.token.${uid}`, btoa(hex));
    }
    const getDoc = holder.fake.api.getDoc;
    let release = () => {};
    holder.fake.api.getDoc = async (ref: any) => {
      if (ref.path === `Users/${UID}`) await new Promise<void>((resolve) => { release = resolve; });
      return getDoc(ref);
    };

    cleanup();
    vi.resetModules();
    const { default: App } = await import("./App");
    await act(async () => { render(<App />); });
    await act(async () => { holder.setUser({ uid: "user-2" }); });
    await screen.findByText("home");
    await act(async () => { release(); await new Promise((resolve) => setTimeout(resolve, 50)); });

    const { getCurrentRepositoryUserId } = await import("./data/repositories");
    expect(getCurrentRepositoryUserId()).toBe("user-2");
    expect(sessionStorage.getItem(`guapp_crypto.secretHash.${UID}`)).toBeNull();
  });

  it("reads the person once to open with a saved key, and again before writing with a typed one", async () => {
    const { default: Encryptor } = await import("./data/crypt/Encryptor");
    const encryptor = new Encryptor(1);
    await encryptor.initWithPass(PASSWORD);
    const { hex } = await Encryptor.createHash(PASSWORD);
    holder.fake.remoteSet(`Users/${UID}`, await encryptor.encrypt({ privateHash: hex, fullyMigrated: true }));
    const getDoc = vi.spyOn(holder.fake.api, "getDoc");
    const reads = () => getDoc.mock.calls.filter(([ref]: any) => ref.path === `Users/${UID}`).length;

    // The password was asked: what was read at the start may be old when the person types it
    await load();
    await screen.findByText("unlock");
    expect(reads()).toBe(1);
    await unlock(PASSWORD);
    await screen.findByText("home");
    expect(reads()).toBe(2);

    newTab();
    localStorage.setItem(`guapp_crypto.token.${UID}`, btoa(hex));
    getDoc.mockClear();
    await load();
    await screen.findByText("home");
    expect(reads()).toBe(1);
  });

  it("discards a saved key that is not the one of the account", async () => {
    const { default: Encryptor } = await import("./data/crypt/Encryptor");
    const encryptor = new Encryptor(1);
    await encryptor.initWithPass(PASSWORD);
    const { hex } = await Encryptor.createHash(PASSWORD);
    holder.fake.remoteSet(`Users/${UID}`, await encryptor.encrypt({ privateHash: hex, fullyMigrated: false }));
    const before = new Map(holder.fake.server);
    localStorage.setItem(`guapp_crypto.token.${UID}`, btoa((await Encryptor.createHash("wrong")).hex));

    await load();
    await screen.findByText("unlock");
    expect(holder.fake.server).toEqual(before);
    expect(localStorage.getItem(`guapp_crypto.token.${UID}`)).toBeNull();
  });
});
