import { DocumentModel } from "@models";
import { getCurrentUser } from "@configs";
import getRepositories, {
  RepoName,
  Repositories,
  RepositoryWithCrypt,
  type BaseRepository,
  type User,
} from "@repositories";
import type { DataProgressInfo } from "@components/DataProgress";
import { ProjectStorage } from "@utils/ProjectStorage";
import { clearSession } from "@utils/clearSession";
import { clearAIMicrophoneOnboardingFlags } from "@componentsDeprecated/voice/AIMicrophoneOnboarding.model";
import { clearAssistantOnboardingDismissal } from "@features/assistant/utils/onboardingStorage";
import { dispatchAssistantEvent } from "@features/assistant/utils/assistantEvents";

const RESAVE_CHUNK_SIZE = 100;
/** ZIP folder with records that the current key cannot decrypt. They are kept, never imported. */
const UNREADABLE_FOLDER = "unreadable/";
const PROTECTED_USER_DATA_REPOS: RepoName[] = ["banks", "resourcesUse"];
/** privateHash is the encryption key itself: neither field may leave or enter the account. */
const USER_CREDENTIAL_FIELDS = ["privateHash", "fullyMigrated"];
/** Free text that may look like an ISO date but must stay a string. */
const TEXT_FIELDS = ["id", "name", "description", "observation", "title", "summary", "content", "processedAt"];

export type ExportFormat = "json" | "csv" | "all";
export type ProgressUpdater = (progress: DataProgressInfo | null) => void;
export type ExportFailure = {
  domain: string;
  message: string;
  /** The records cannot be read, but the ZIP keeps their original encrypted copy. */
  preserved?: boolean;
};

type ExportUserDataOptions = {
  password?: string;
};

export type ImportUserDataOptions = {
  /** Password tried first on protected ZIP files. */
  password?: string;
  /** Asks for a password; `retry` is true after a wrong one. Return null to give up. */
  requestPassword?: (fileName: string, retry: boolean) => Promise<string | null> | string | null;
};

export type ExportUserDataResult = {
  fileName: string;
  exportedDomains: RepoName[];
  failedDomains: ExportFailure[];
};

export type ImportUserDataResult = {
  importedFiles: {
    domain: RepoName;
    fileName: string;
    importedCount: number;
  }[];
  failedFiles: {
    fileName: string;
    message: string;
  }[];
  totalImportedCount: number;
};

export function isProtectedUserDataRepo(repoName: RepoName): boolean {
  return PROTECTED_USER_DATA_REPOS.includes(repoName);
}

export async function exportUserData(
  format: ExportFormat,
  setProgress?: ProgressUpdater,
  options: ExportUserDataOptions = {},
): Promise<ExportUserDataResult> {
  const allRepos = getRepositories();
  const repoKeys = Object.keys(allRepos) as RepoName[];
  const exportedDomains: RepoName[] = [];
  const failedDomains: ExportFailure[] = [];
  const date = new Date().toISOString().split("T")[0];
  const password = options.password?.trim();
  const fileName = buildExportZipFileName(format, date, Boolean(password));
  const { BlobWriter, TextReader, ZipWriter } = await import("@zip.js/zip.js");
  const zipWriter = new ZipWriter(new BlobWriter("application/zip"));

  try {
    for (const [index, key] of repoKeys.entries()) {
      setProgress?.({
        domain: key,
        current: index + 1,
        max: repoKeys.length,
      });

      try {
        const repo = allRepos[key];
        if (!repo.isReady) {
          await repo.waitUntilReady();
        }

        const documents = await repo.getAll();
        const unreadableIds = new Set(documents.filter(isEncryptedRecord).map(({ id }) => id));
        const data = removeCredentials(key, documents.filter(({ id }) => !unreadableIds.has(id)));
        if (format === "json" || format === "all") {
          await zipWriter.add(
            `${key}.json`,
            new TextReader(
              JSON.stringify(
              {
                schemaVersion: 2,
                collection: key,
                date: new Date().toISOString(),
                documents: data,
              },
              null,
              2,
            ),
            ),
            password ? { password } : undefined,
          );
        }
        if (format === "csv" || format === "all") {
          await zipWriter.add(
            `${key}.csv`,
            new TextReader(toCSV(data)),
            password ? { password } : undefined,
          );
        }
        if (unreadableIds.size > 0) {
          if (key === "user") throw new Error("Os dados da conta não puderam ser lidos.");
          const original = (await repo.getAllRaw()).filter(({ id }) => unreadableIds.has(id));
          // The others were already deleted: with the wrong key, that mark may be read as not deleted.
          if (original.length > 0) {
            const fileName = `${UNREADABLE_FOLDER}${key}.json`;
            await zipWriter.add(
              fileName,
              new TextReader(JSON.stringify({ collection: key, documents: original }, null, 2)),
              password ? { password } : undefined,
            );
            failedDomains.push({
              domain: key,
              message: `${original.length} registro(s) não puderam ser lidos. O ZIP guarda a cópia cifrada em "${fileName}".`,
              preserved: true,
            });
          }
        }
        exportedDomains.push(key);
      } catch (error) {
        const message = formatExportError(error);
        failedDomains.push({ domain: key, message });
        console.error(`Failed to export repository "${key}"`, error);
      }
    }

    await zipWriter.add(
      "export-report.json",
      new TextReader(
        JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          format,
          exportedDomains,
          failedDomains,
        },
        null,
        2,
      ),
      ),
      password ? { password } : undefined,
    );

    const blob = await zipWriter.close();
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    URL.revokeObjectURL(url);
    return {
      fileName,
      exportedDomains,
      failedDomains,
    };
  } finally {
    setProgress?.(null);
  }
}

function buildExportZipFileName(
  format: ExportFormat,
  date: string,
  passwordProtected: boolean,
): string {
  const userEmail = getCurrentUser()?.email || "unknown";
  const formatPart = format.toUpperCase();
  const modePart = passwordProtected ? " PROTECTED" : "";
  return `GUMyFinances ${userEmail} ${date} ${formatPart}${modePart}.zip`;
}

export async function deleteAllUserData(setProgress?: ProgressUpdater): Promise<void> {
  const repositories = getRepositories();
  // The user document holds the key check, so it goes last: a failure midway keeps the data readable.
  const entries = (Object.entries(repositories) as [RepoName, Repositories[RepoName]][])
    .filter(([key]) => !isProtectedUserDataRepo(key))
    .sort(([left], [right]) => Number(left === "user") - Number(right === "user"));

  try {
    const exportResult = await exportUserData("all");
    const lostDomains = exportResult.failedDomains.filter(({ preserved }) => !preserved);
    if (lostDomains.length > 0) {
      throw new Error(
        `Backup incompleto antes da exclusão: ${lostDomains
          .map(({ domain }) => domain)
          .join(", ")}`,
      );
    }

    for (const [index, [key, repo]] of entries.entries()) {
      setProgress?.({
        domain: key,
        current: index + 1,
        max: entries.length,
      });
      await repo.deleteAll();
    }

    await clearSession();
  } finally {
    setProgress?.(null);
  }
}

export async function importUserData(
  files: File[],
  setProgress?: ProgressUpdater,
  options: ImportUserDataOptions = {},
): Promise<ImportUserDataResult> {
  const allRepos = getRepositories();
  const repoNames = Object.keys(allRepos) as RepoName[];
  const importedFiles: ImportUserDataResult["importedFiles"] = [];
  const failedFiles: ImportUserDataResult["failedFiles"] = [];
  let skippedProtectedFiles = 0;
  let totalImportedCount = 0;

  try {
    const sources: ImportSource[] = [];
    for (const file of files) {
      try {
        sources.push(...await readImportSources(file, options));
      } catch (error) {
        failedFiles.push({ fileName: file.name, message: formatImportError(error) });
      }
    }

    for (const [index, { fileName, text }] of sources.entries()) {
      try {
        const payload = parseImportPayload(text, fileName, repoNames);
        // Older backups may mix a few unreadable records with good ones: only those are left out.
        const documents = payload.documents.filter((document) => !isEncryptedRecord(document));
        const unreadableCount = payload.documents.length - documents.length;
        if (unreadableCount > 0 && documents.length === 0) {
          throw new Error("Backups JSON criptografados não são mais suportados. Exporte novamente no formato padrão.");
        }
        if (isProtectedUserDataRepo(payload.collection)) {
          skippedProtectedFiles++;
          continue;
        }

        const count = documents.length;
        const reportProgress = (current: number) => setProgress?.({
          domain: payload.collection,
          current: index + 1,
          max: sources.length,
          sub: { current, max: count },
        });
        reportProgress(0);

        if (payload.collection === "user") {
          await restoreUserPreferences(documents);
        } else {
          const repo = allRepos[payload.collection] as unknown as BaseRepository<DocumentModel>;
          if (!repo.isReady) {
            await repo.waitUntilReady();
          }
          // saveAll keeps these objects in memory, so they need the getters of the real model.
          await repo.saveAll(documents.map((document) =>
            Object.assign(new repo.modelClass(), document),
          ));
        }

        reportProgress(count);
        importedFiles.push({ domain: payload.collection, fileName, importedCount: count });
        totalImportedCount += count;
        if (unreadableCount > 0) {
          failedFiles.push({
            fileName,
            message: `${unreadableCount} registro(s) cifrados com outra chave não foram restaurados.`,
          });
        }
      } catch (error) {
        failedFiles.push({ fileName, message: formatImportError(error) });
      }
    }

    if (importedFiles.length === 0 && skippedProtectedFiles === 0) {
      throw new Error(
        failedFiles[0]?.message || "Nenhum arquivo válido foi importado.",
      );
    }

    return {
      importedFiles,
      failedFiles,
      totalImportedCount,
    };
  } finally {
    setProgress?.(null);
  }
}

type ImportSource = { fileName: string; text: string };

async function readImportSources(file: File, options: ImportUserDataOptions): Promise<ImportSource[]> {
  const isZip = /\.zip$/i.test(file.name) || (await file.slice(0, 2).text()) === "PK";
  if (!isZip) {
    return [{ fileName: file.name, text: await file.text() }];
  }

  const zip = await import("@zip.js/zip.js");
  const reader = new zip.ZipReader(new zip.BlobReader(file));
  try {
    const entries = await reader.getEntries().catch(() => {
      throw new Error("O arquivo não é um ZIP válido ou está corrompido.");
    });
    const jsonEntries = entries.filter(({ directory, filename }) =>
      !directory && /\.json$/i.test(filename) && !/(^|\/)export-report\.json$/i.test(filename)
      && !filename.startsWith(UNREADABLE_FOLDER),
    );
    if (jsonEntries.length === 0) {
      throw new Error("O ZIP não contém nenhum arquivo JSON de backup. Exportações em CSV não podem ser restauradas.");
    }

    const readAll = async (password?: string) => {
      const sources: ImportSource[] = [];
      for (const entry of jsonEntries) {
        if (entry.directory) continue;
        const text = await entry.getData(new zip.TextWriter(), { password, checkSignature: true });
        sources.push({ fileName: `${file.name}/${entry.filename}`, text });
      }
      return sources;
    };

    // Everything is read before anything is written: a bad password or a damaged entry restores nothing.
    if (!jsonEntries.some(({ encrypted }) => encrypted)) {
      return await readAll().catch(() => {
        throw new Error("O ZIP está corrompido e não pôde ser lido.");
      });
    }

    let password = options.password?.trim() || null;
    let retry = false;
    while (true) {
      password ??= (await options.requestPassword?.(file.name, retry))?.trim() || null;
      if (!password) {
        throw new Error(retry
          ? "Senha incorreta para este ZIP."
          : "Este ZIP é protegido por senha. Informe a senha usada na exportação.");
      }
      try {
        return await readAll(password);
      } catch (error) {
        if (!(error instanceof Error) || error.message !== zip.ERR_INVALID_PASSWORD) {
          throw new Error("O ZIP está corrompido e não pôde ser lido.");
        }
        password = null;
        retry = true;
      }
    }
  } finally {
    await reader.close();
  }
}

/** Restores preferences onto the signed-in user, never the credentials or the original owner id. */
async function restoreUserPreferences(documents: DocumentModel[]): Promise<void> {
  const { onboardingDone } = (documents[0] ?? {}) as Partial<User>;
  if (typeof onboardingDone === "boolean") {
    await getRepositories().user.updateUserData({ onboardingDone });
  }
}

function removeCredentials(repoName: RepoName, documents: DocumentModel[]): DocumentModel[] {
  if (repoName !== "user") return documents;
  return documents.map((document) => Object.fromEntries(
    Object.entries(document).filter(([field]) => !USER_CREDENTIAL_FIELDS.includes(field)),
  ) as unknown as DocumentModel);
}

export async function toggleEncryptionAndResave(
  encryptionDisabled: boolean,
  setProgress?: ProgressUpdater,
): Promise<boolean> {
  const newValue = !encryptionDisabled;
  ProjectStorage.set("disableEncryption", newValue ? "true" : "false");

  const repositories = Object.entries(getRepositories()).filter(
    ([, repo]) => repo instanceof RepositoryWithCrypt,
  ) as [string, RepositoryWithCrypt<any>][];

  try {
    for (const [index, [key, repo]] of repositories.entries()) {
      if (!repo.isReady) {
        await repo.waitUntilReady();
      }

      const allItems = repo.getCache(true);
      let savedCount = 0;

      setProgress?.({
        domain: key,
        current: index + 1,
        max: repositories.length,
        sub: {
          current: savedCount,
          max: allItems.length,
        },
      });

      while (savedCount < allItems.length) {
        const chunk = allItems.slice(savedCount, savedCount + RESAVE_CHUNK_SIZE);
        await repo.saveAll(chunk);
        savedCount += chunk.length;
        setProgress?.({
          domain: key,
          current: index + 1,
          max: repositories.length,
          sub: {
            current: savedCount,
            max: allItems.length,
          },
        });
      }
    }

    return newValue;
  } catch (error) {
    ProjectStorage.set("disableEncryption", encryptionDisabled ? "true" : "false");
    throw error;
  } finally {
    setProgress?.(null);
  }
}

export async function resetAssistantOnboarding(): Promise<void> {
  try {
    await getRepositories().user.clearOnboardingFlag();
  } catch (error) {
    console.error("Failed to clear assistant onboarding flag", error);
  }

  clearAssistantOnboardingDismissal();
  dispatchAssistantEvent("assistant:onboarding-reset");
}

export async function getAssistantOnboardingEnabled(): Promise<boolean> {
  const user = await getRepositories().user.getUserData();
  return !user.onboardingDone;
}

export async function setAssistantOnboardingEnabled(enabled: boolean): Promise<void> {
  if (enabled) {
    await getRepositories().user.clearOnboardingFlag();
    clearAssistantOnboardingDismissal();
    dispatchAssistantEvent("assistant:onboarding-reset");
    return;
  }

  await getRepositories().user.updateUserData({ onboardingDone: true });
}

export function resetMicrophoneOnboarding(): void {
  clearAIMicrophoneOnboardingFlags();
}

export async function killAccountRegisters(accountId: string): Promise<{
  deletedCount: number;
  accountName?: string;
}> {
  const { accountTransactions, accounts } = getRepositories();

  if (!accountTransactions.isReady) {
    await accountTransactions.waitUntilReady();
  }
  if (!accounts.isReady) {
    await accounts.waitUntilReady();
  }

  const registers = accountTransactions
    .getCache(true)
    .filter((registry) => registry.accountId === accountId)
    .sort((a, b) => b.date.getTime() - a.date.getTime());

  for (const registry of registers) {
    await accountTransactions.delete(registry.id, false);
  }

  return {
    deletedCount: registers.length,
    accountName: accounts.getLocalById(accountId)?.name,
  };
}

function toCSV(data: DocumentModel[]): string {
  const headers = data.reduce((acc, item) => {
    Object.keys(item).forEach((key) => {
      if (!acc.includes(key)) {
        acc.push(key);
      }
    });
    return acc;
  }, [] as string[]);

  const csvRows = [headers.join(",")];
  data.forEach((item) => {
    const values = headers.map((header) =>
      JSON.stringify(item[header as keyof DocumentModel])?.replaceAll(",", ";"),
    );
    csvRows.push(values.join(","));
  });

  return csvRows.join("\n");
}

function formatExportError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === "string") {
    return error;
  }
  return "Unknown export error";
}

function formatImportError(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown import error";
}

type ImportPayload = {
  schemaVersion?: number;
  collection: RepoName;
  date: string;
  documents: DocumentModel[];
};

export function parseImportPayload(rawContent: string, fileName: string, repoNames: RepoName[]): ImportPayload {
  const parsed = JSON.parse(rawContent, importJsonReviver) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Formato inválido em "${fileName}". Esperado: objeto JSON.`);
  }

  const payload = parsed as Partial<ImportPayload>;
  if (typeof payload.collection !== "string" || payload.collection.trim().length === 0) {
    throw new Error(`Formato inválido em "${fileName}": campo "collection" ausente.`);
  }
  if (payload.collection.includes("/")) {
    throw new Error(
      `Formato inválido em "${fileName}": "collection" deve conter apenas o nome da coleção.`,
    );
  }
  if (!repoNames.includes(payload.collection as RepoName)) {
    throw new Error(`Coleção desconhecida em "${fileName}": ${payload.collection}.`);
  }
  if (typeof payload.date !== "string" && !(payload.date instanceof Date)) {
    throw new Error(`Formato inválido em "${fileName}": campo "date" ausente.`);
  }
  if (!Array.isArray(payload.documents)) {
    throw new Error(`Formato inválido em "${fileName}": campo "documents" deve ser um array.`);
  }
  for (const [index, document] of payload.documents.entries()) {
    if (!document || typeof document !== "object") {
      throw new Error(`Formato inválido em "${fileName}": documento ${index + 1} inválido.`);
    }
    const id = (document as Partial<DocumentModel>).id;
    if (typeof id !== "string" || id.trim().length === 0) {
      throw new Error(
        `Formato inválido em "${fileName}": documento ${index + 1} sem campo "id" válido.`,
      );
    }
  }

  return {
    collection: payload.collection as RepoName,
    date: payload.date instanceof Date
      ? payload.date.toISOString()
      : payload.date,
    documents: payload.documents as DocumentModel[],
  };
}

function importJsonReviver(key: string, value: unknown): unknown {
  if (typeof value === "string" && !TEXT_FIELDS.includes(key) && isIsoDateString(value)) {
    return new Date(value);
  }
  return value;
}

function isIsoDateString(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value);
}

export function isEncryptedImport(
  payload: Pick<ImportPayload, "documents"> & { encryption?: { isEncrypted?: boolean } },
  documents: Record<string, unknown>[] = payload.documents as Record<string, unknown>[],
): boolean {
  if (payload.encryption?.isEncrypted) {
    return true;
  }
  return documents.some((document) => isEncryptedRecord(document));
}

function isEncryptedRecord(value: unknown): value is Record<string, unknown> & { encrypted: boolean | number } {
  return Boolean(
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.prototype.hasOwnProperty.call(value, "encrypted") &&
    (typeof (value as { encrypted?: unknown }).encrypted === "boolean" ||
      typeof (value as { encrypted?: unknown }).encrypted === "number"),
  );
}
