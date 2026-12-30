import { beforeEach, describe, expect, it, vi } from "vitest";
import { Blob as NodeBlob, File as NodeFile } from "node:buffer";
import { webcrypto } from "node:crypto";

const fake = vi.hoisted(() => ({
  docs: new Map<string, Record<string, unknown>>(),
  commits: [] as number[],
  nextId: 0,
}));

// Firestore em memória, com o mesmo limite de escritas por lote do servidor.
vi.mock("firebase/firestore", async (importOriginal) => {
  const original = await importOriginal<typeof import("firebase/firestore")>();
  type Ref = { path: string; id: string };
  type Query = { path: string; filters: ((data: any) => boolean)[]; max?: number; sort?: [string, string] };
  const clone = (value: any): any => {
    if (value === undefined) throw new Error("Unsupported field value: undefined");
    if (value instanceof Date) return original.Timestamp.fromDate(value);
    if (Array.isArray(value)) return value.map(clone);
    if (value && value.constructor === Object) {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clone(item)]));
    }
    return value;
  };
  const write = (path: string, data: any, merge = false) =>
    fake.docs.set(path, { ...(merge ? fake.docs.get(path) : {}), ...clone(data) });
  const metadata = { fromCache: false, hasPendingWrites: false };
  const snapshot = (path: string) => ({
    metadata,
    id: path.split("/").pop()!,
    exists: () => fake.docs.has(path),
    data: () => fake.docs.get(path) && ({ ...fake.docs.get(path) }),
  });
  const read = async (query: Query) => {
    let docs = [...fake.docs.keys()]
      .filter((path) => path.slice(0, path.lastIndexOf("/")) === query.path)
      .map(snapshot)
      .filter((item) => (query.filters ?? []).every((filter) => filter(item.data())));
    if (query.sort) {
      const [field, direction] = query.sort;
      docs = docs.sort((a: any, b: any) =>
        (Number(a.data()[field]) - Number(b.data()[field])) * (direction === "desc" ? -1 : 1));
    }
    if (query.max) docs = docs.slice(0, query.max);
    return { docs, metadata, size: docs.length, empty: docs.length === 0, docChanges: () => [] };
  };
  const doc = (parent: any, id?: string): Ref => {
    if (id === "") throw new Error("Function doc() cannot be called with an empty path.");
    const key = id ?? `auto-${++fake.nextId}`;
    return { path: `${parent.path}/${key}`, id: key };
  };
  return {
    ...original,
    getFirestore: () => ({}),
    collection: (_db: unknown, path: string) => ({ path, filters: [] }),
    doc,
    addDoc: async (parent: any, data: any) => { const ref = doc(parent); write(ref.path, data); return ref; },
    setDoc: async (ref: Ref, data: any, options?: { merge?: boolean }) => write(ref.path, data, options?.merge),
    updateDoc: async (ref: Ref, data: any) => write(ref.path, data, true),
    deleteDoc: async (ref: Ref) => { fake.docs.delete(ref.path); },
    getDoc: async (ref: Ref) => snapshot(ref.path),
    getDocFromCache: async (ref: Ref) => snapshot(ref.path),
    getCountFromServer: async (query: Query) => { const { size } = await read(query); return { data: () => ({ count: size }) }; },
    getDocs: read, getDocsFromServer: read, getDocsFromCache: read,
    query: (base: Query, ...steps: ((query: Query) => Query)[]) => steps.reduce((acc, step) => step(acc), base),
    or: (...steps: ((query: Query) => Query)[]) => (query: Query) => ({
      ...query,
      filters: [...query.filters, (data: any) => steps
        .some((step) => step({ path: query.path, filters: [] }).filters.every((filter) => filter(data)))],
    }),
    where: (field: string, op: string, expected: any) => (query: Query) => ({
      ...query,
      filters: [...query.filters, (data: any) => {
        if (op === "in") return expected.includes(data[field]);
        if (op !== "==" && typeof data[field] !== typeof expected) return false;
        if (op === ">") return Number(data[field]) > Number(expected);
        if (op === ">=") return Number(data[field]) >= Number(expected);
        return data[field] === expected;
      }],
    }),
    orderBy: (field: string, direction = "asc") => (query: Query) => ({ ...query, sort: [field, direction] }),
    limit: (max: number) => (query: Query) => ({ ...query, max }),
    onSnapshot: () => () => undefined,
    writeBatch: () => {
      const operations: (() => void)[] = [];
      return {
        set: (ref: Ref, data: any, options?: { merge?: boolean }) => { const value = clone(data); operations.push(() => write(ref.path, value, options?.merge)); },
        update: (ref: Ref, data: any) => { const value = clone(data); operations.push(() => write(ref.path, value, true)); },
        delete: (ref: Ref) => operations.push(() => fake.docs.delete(ref.path)),
        commit: async () => {
          if (operations.length > 500) throw new Error("maximum 500 writes allowed per request");
          fake.commits.push(operations.length);
          operations.forEach((run) => run());
        },
      };
    },
  };
});
vi.mock("@configs", () => ({
  app: {}, auth: {}, functions: {},
  getCurrentUser: () => null,
  clearFirestore: async () => undefined,
}));
vi.mock("@utils/clearSession", () => ({ clearSession: vi.fn(async () => undefined) }));
vi.mock("firebase/functions", () => ({ httpsCallable: () => async () => ({ data: {} }) }));

import {
  AccountsRegistry, Category, CreditCardInvoice, RegistryType, TransferTransaction,
} from "@models";
import getRepositories, { clearRepositories, resetRepositories } from "@repositories";
import Encryptor from "../../data/crypt/Encryptor";
import {
  deleteAllUserData, exportUserData, importUserData, toggleEncryptionAndResave,
} from "./settingsActions";

let exported: Blob | null = null;

async function login(uid: string, password = `senha-${uid}`) {
  clearRepositories();
  const hash = await Encryptor.createHash(password);
  await resetRepositories(uid, hash);
  await getRepositories().user.updateUserData({ privateHash: hash.hex, fullyMigrated: true });
  return hash.hex;
}

async function exportZip(password?: string, format: "json" | "csv" | "all" = "json") {
  exported = null;
  const result = await exportUserData(format, undefined, { password });
  expect(result.failedDomains).toEqual([]);
  return new File([exported!], result.fileName, { type: "application/zip" });
}

async function readZip(file: File) {
  const { BlobReader, TextWriter, ZipReader } = await import("@zip.js/zip.js");
  const reader = new ZipReader(new BlobReader(file));
  const entries = await reader.getEntries();
  const files: Record<string, string> = {};
  for (const entry of entries) files[entry.filename] = await (entry as any).getData(new TextWriter());
  await reader.close();
  return files;
}

const expense = (id: string, value = -12.34, date = new Date(2026, 1, 3, 14, 5, 6, 789)) =>
  new AccountsRegistry(id, RegistryType.ACCOUNT, "account-1", value, `Compra ${id}`, date, true, ["casa", "mês, ano"], "category-1", "nota");

beforeEach(() => {
  // O Blob do jsdom não implementa arrayBuffer() nem text().
  vi.stubGlobal("Blob", NodeBlob);
  vi.stubGlobal("File", NodeFile);
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("CurrentLangInfo", { short: "pt-BR" });
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
  URL.createObjectURL = vi.fn((blob: Blob) => { exported = blob; return "blob:test"; }) as any;
  URL.revokeObjectURL = vi.fn();
  localStorage.clear();
  sessionStorage.clear();
  window.isDevelopment = false;
  fake.docs.clear();
  fake.commits.length = 0;
});

describe("backup ZIP", () => {
  it("restaura em outra conta datas, centavos, tags, transferências e faturas", async () => {
    await login("origem");
    const source = getRepositories();
    // The saved balances are derived data: no loop over the collections finds them
    expect(source.balanceCache).toBeDefined();
    expect(Object.keys(source)).not.toContain("balanceCache");
    const transfer = new TransferTransaction(
      "", { transferId: "transfer-1", sourceAccountId: "account-1", targetAccountId: "account-2" },
      "account-1", new Date(2026, 0, 31, 23, 59, 59), "Reserva", 1000.01, ["reserva"],
    );
    const [out, into] = transfer.toTuple();
    out.id = "transfer-out";
    into.id = "transfer-in";
    await source.accountTransactions.saveAll([expense("e1"), expense("e2", -0.1), out, into]);
    await source.categories.saveAll([new Category("category-1", "Casa", "house", "#ffffff")]);
    await source.creditCardsInvoices.saveAll([
      new CreditCardInvoice("invoice-1", "card-1", new Date(2026, 1, 1), 2026, 2, 199.99, new Date(2026, 1, 10), "account-1", 199.99),
    ]);
    const file = await exportZip();

    await login("destino");
    const result = await importUserData([file]);
    expect(result.failedFiles).toEqual([]);
    expect(result.importedFiles.map((item) => item.domain)).toEqual(expect.arrayContaining(["accountTransactions", "categories"]));

    // Getters e métodos do modelo precisam funcionar logo após importar, sem recarregar.
    expect(getRepositories().creditCardsInvoices.getLocalById("invoice-1")?.paid).toBe(true);
    expect(getRepositories().accountTransactions.getLocalById("e1")).toBeInstanceOf(AccountsRegistry);

    // Relê do banco, como após um novo login.
    await login("destino");
    const target = getRepositories();
    await Promise.all([target.accountTransactions.getAll(), target.creditCardsInvoices.getAll(), target.categories.getAll()]);
    expect(target.accountTransactions.getLocalById("e1")).toMatchObject({
      value: -12.34, date: new Date(2026, 1, 3, 14, 5, 6, 789), tags: ["casa", "mês, ano"],
      categoryId: "category-1", observation: "nota", paid: true, accountId: "account-1",
    });
    expect(target.accountTransactions.getLocalById("e2")?.value).toBe(-0.1);
    expect(target.accountTransactions.getLocalById("transfer-out")).toMatchObject({ value: -1000.01, transfer: transfer.transfer });
    expect(target.accountTransactions.getLocalById("transfer-in")).toMatchObject({ value: 1000.01, transfer: transfer.transfer });
    expect(target.creditCardsInvoices.getLocalById("invoice-1")).toMatchObject({ value: 199.99, paymentDate: new Date(2026, 1, 10) });
    expect(target.categories.getLocalById("category-1")?.name).toBe("Casa");
  });

  it("restaura ZIP com senha e pede de novo quando a senha está errada", async () => {
    await login("origem");
    await getRepositories().accountTransactions.saveAll([expense("e1")]);
    const file = await exportZip("segredo");
    await login("destino");

    await expect(importUserData([file])).rejects.toThrow(/protegido por senha/i);
    await expect(importUserData([file], undefined, { password: "errada" })).rejects.toThrow(/senha incorreta/i);
    expect(getRepositories().accountTransactions.getCache()).toEqual([]);

    const requestPassword = vi.fn().mockResolvedValueOnce("errada").mockResolvedValueOnce("segredo");
    const result = await importUserData([file], undefined, { requestPassword });
    expect(result.failedFiles).toEqual([]);
    expect(requestPassword.mock.calls).toEqual([[file.name, false], [file.name, true]]);
    expect(getRepositories().accountTransactions.getLocalById("e1")?.value).toBe(-12.34);
  });

  it("ignora CSV e relatório, e explica quando o ZIP só tem CSV", async () => {
    await login("origem");
    await getRepositories().accountTransactions.saveAll([expense("e1")]);
    const all = await exportZip(undefined, "all");
    const csv = await exportZip(undefined, "csv");
    await login("destino");

    const result = await importUserData([all]);
    expect(result.failedFiles).toEqual([]);
    expect(result.importedFiles.some((item) => /csv|report/.test(item.fileName))).toBe(false);
    await expect(importUserData([csv])).rejects.toThrow(/nenhum arquivo JSON/i);
  });

  it("recusa ZIP inválido e continua aceitando JSON solto", async () => {
    await login("origem");
    await expect(importUserData([new File(["lixo"], "backup.zip")])).rejects.toThrow(/não é um ZIP válido/i);

    const json = JSON.stringify({ collection: "accountTransactions", date: new Date(), documents: [expense("solto")] });
    const result = await importUserData([new File([json], "accountTransactions.json")]);
    expect(result.totalImportedCount).toBe(1);
  });

  it("restaura e apaga coleções com mais de 500 documentos", async () => {
    await login("origem");
    const documents = Array.from({ length: 1203 }, (_, index) => expense(`item-${index}`, -index / 100));
    const json = JSON.stringify({ collection: "accountTransactions", date: new Date(), documents });
    const result = await importUserData([new File([json], "accountTransactions.json")]);
    expect(result).toMatchObject({ failedFiles: [], totalImportedCount: 1203 });
    // Deleting everything leaves a mark, which tells the other devices
    const stored = () => [...fake.docs.keys()].filter((path) => path.startsWith("Users/origem/AccountsRegistries/") && !path.endsWith("/_wiped")).length;
    expect(stored()).toBe(1203);
    expect(Math.max(...fake.commits)).toBeLessThanOrEqual(500);

    await deleteAllUserData();
    expect(stored()).toBe(0);
  }, 30_000);

  it("não exporta excluídos e mantém excluído um registro marcado no JSON", async () => {
    await login("origem");
    const { accountTransactions } = getRepositories();
    const deleted = expense("apagado");
    deleted._deletedAt = new Date(2026, 2, 1);
    await accountTransactions.saveAll([expense("ativo"), deleted]);
    const files = await readZip(await exportZip());
    expect(JSON.parse(files["accountTransactions.json"]).documents.map((item: any) => item.id)).toEqual(["ativo"]);

    await login("destino");
    const json = JSON.stringify({ collection: "accountTransactions", date: new Date(), documents: [deleted] });
    await importUserData([new File([json], "accountTransactions.json")]);
    await login("destino");
    expect(await getRepositories().accountTransactions.getAll()).toEqual([]);
  });

  it("não converte em data um texto que só parece data", async () => {
    await login("origem");
    const item = expense("texto");
    item.description = "2026-04-03T12:00:00.000Z";
    await getRepositories().accountTransactions.saveAll([item]);
    const file = await exportZip();
    await login("destino");
    await importUserData([file]);
    expect(getRepositories().accountTransactions.getLocalById("texto")?.description).toBe("2026-04-03T12:00:00.000Z");
  });
});

describe("documento do usuário", () => {
  it("não expõe a chave em JSON nem em CSV", async () => {
    const hash = await login("origem");
    const files = await readZip(await exportZip(undefined, "all"));
    expect(files["user.json"]).toBeDefined();
    for (const content of Object.values(files)) {
      expect(content).not.toContain(hash);
      expect(content).not.toMatch(/privateHash|fullyMigrated/);
    }
  });

  it("restaura só preferências, sem trocar a credencial nem o dono", async () => {
    const sourceHash = await login("origem");
    const targetHash = await login("destino");
    const json = JSON.stringify({
      collection: "user", date: new Date(),
      documents: [{ id: "origem", privateHash: sourceHash, fullyMigrated: false, onboardingDone: true }],
    });
    const before = JSON.stringify(fake.docs.get("Users/origem"));
    await importUserData([new File([json], "user.json")]);

    const user = await getRepositories().user.getUserData();
    expect(user).toMatchObject({ id: "destino", privateHash: targetHash, fullyMigrated: true, onboardingDone: true });
    expect(JSON.stringify(fake.docs.get("Users/origem"))).toBe(before);
  });
});

describe("proteções na mesma conta", () => {
  it("não troca a senha atual ao importar um backup antigo que ainda contém a chave", async () => {
    const oldHash = await login("origem", "senha-antiga");
    const newHash = await login("origem", "senha-nova");
    const json = JSON.stringify({
      collection: "user", date: new Date(), documents: [{ id: "origem", privateHash: oldHash, onboardingDone: true }],
    });
    await importUserData([new File([json], "user.json")]);
    expect((await getRepositories().user.getUserData()).privateHash).toBe(newHash);
  });

  it("preserva a credencial quando a exclusão dos dados falha no meio", async () => {
    const hash = await login("origem");
    vi.spyOn(getRepositories().creditCards, "deleteAll").mockRejectedValue(new Error("offline"));
    await expect(deleteAllUserData()).rejects.toThrow("offline");
    expect((await getRepositories().user.getUserData()).privateHash).toBe(hash);
  });
});

describe("alternar criptografia", () => {
  it("separa registros ilegíveis, restaura os demais e ainda permite apagar os dados", async () => {
    await login("ana");
    await getRepositories().accountTransactions.saveAll([expense("boa-1"), expense("boa-2")]);
    const lostKey = new Encryptor(1);
    await lostKey.initWithPass("senha-perdida", 1);
    const path = [...fake.docs.keys()].find((key) => key.endsWith("/boa-1"))!.replace("boa-1", "ilegivel");
    const original = await lostKey.encrypt({ accountId: "account-1", description: "Perdida", value: -10 });
    fake.docs.set(path, original);
    clearRepositories();
    await resetRepositories("ana", await Encryptor.createHash("senha-ana"));

    exported = null;
    const result = await exportUserData("json");
    expect(result.failedDomains).toEqual([expect.objectContaining({ domain: "accountTransactions", preserved: true })]);
    const file = new File([exported!], result.fileName);
    const files = await readZip(file);
    expect(JSON.parse(files["accountTransactions.json"]).documents.map((item: any) => item.id).sort()).toEqual(["boa-1", "boa-2"]);
    const [kept] = JSON.parse(files["unreadable/accountTransactions.json"]).documents;
    expect(kept).toEqual({ id: "ilegivel", ...original });

    await deleteAllUserData();
    expect([...fake.docs.keys()].filter((key) => key.startsWith(path.slice(0, path.lastIndexOf("/"))) && !key.endsWith("/_wiped"))).toEqual([]);

    await login("ana");
    const restored = await importUserData([file]);
    expect(restored.failedFiles).toEqual([]);
    expect(getRepositories().accountTransactions.getCache().map(({ id }) => id).sort()).toEqual(["boa-1", "boa-2"]);
  });

  it("não bloqueia a exclusão por registros ilegíveis que já estavam excluídos", async () => {
    await login("ana");
    await getRepositories().accountTransactions.saveAll([expense("boa-1")]);
    const path = [...fake.docs.keys()].find((key) => key.endsWith("/boa-1"))!;
    for (let index = 0; index < 40; index++) {
      const lostKey = new Encryptor(1);
      await lostKey.initWithPass(`senha-perdida-${index}`, 1);
      fake.docs.set(path.replace("boa-1", `excluido-${index}`), await lostKey.encrypt({
        accountId: "account-1", description: "Perdida", value: -10, _deletedAt: new Date(2026, 0, index + 1),
      }));
    }
    clearRepositories();
    await resetRepositories("ana", await Encryptor.createHash("senha-ana"));
    // Some of them look active when decrypted with the wrong key: that is the case under test.
    expect((await getRepositories().accountTransactions.getAll()).length).toBeGreaterThan(1);

    exported = null;
    expect((await exportUserData("json")).failedDomains).toEqual([]);
    await expect(deleteAllUserData()).resolves.toBeUndefined();
  });

  it("restaura os registros bons de um backup antigo misturado com ilegíveis", async () => {
    await login("ana");
    const documents = [JSON.parse(JSON.stringify(expense("boa-1"))), { id: "ruim", encrypted: 1, description: "$Oabc:def" }];
    const file = new File([JSON.stringify({ collection: "accountTransactions", date: "2026-12-01", documents })], "antigo.json");
    const result = await importUserData([file]);
    expect(result.totalImportedCount).toBe(1);
    expect(result.failedFiles).toHaveLength(1);
    expect(getRepositories().accountTransactions.getCache().map(({ id }) => id)).toEqual(["boa-1"]);
  });

  it("regrava os registros sem cifra e depois cifrados", async () => {
    window.isDevelopment = true;
    await login("origem");
    await getRepositories().accountTransactions.saveAll([expense("e1")]);
    const stored = () => fake.docs.get("Users/origem/AccountsRegistries/e1") as any;
    expect(stored().description).not.toBe("Compra e1");

    expect(await toggleEncryptionAndResave(false)).toBe(true);
    expect(stored().description).toBe("Compra e1");
    expect(await toggleEncryptionAndResave(true)).toBe(false);
    expect(stored().description).not.toBe("Compra e1");
  });

  it("volta a preferência anterior quando a regravação falha", async () => {
    window.isDevelopment = true;
    await login("origem");
    await getRepositories().accountTransactions.saveAll([expense("e1")]);
    vi.spyOn(getRepositories().accountTransactions, "saveAll").mockRejectedValue(new Error("offline"));
    await expect(toggleEncryptionAndResave(false)).rejects.toThrow("offline");
    expect(localStorage.getItem("guapp_disableEncryption")).not.toBe("true");
  });
});
