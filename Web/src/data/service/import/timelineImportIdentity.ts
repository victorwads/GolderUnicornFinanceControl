import type { AccountsRegistry, CreditCardRegistry } from "@models";
import type { ParsedOfxTransaction } from "@features/tabs/timeline/ofxParser";
import { toDateInputValue } from "@utils/LocalDate";

type Registry = AccountsRegistry | CreditCardRegistry;

/** A transaction of the file, told apart from others that look the same. */
export interface ImportEntry {
  /** Unique in the file, unlike what the bank sends. */
  previewId: string;
  /** Key used by the duplicate analysis, which may repeat. */
  analysisId: string;
  /** Saved with the entry to recognize it if the file is imported again. */
  identity: string;
  transaction: ParsedOfxTransaction;
}

const toAmount = (value: number) => (Math.round(value * 100) / 100).toFixed(2);
const normalize = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Banks may repeat a fitId or leave it out, so it never identifies a purchase alone. Transactions
 * with everything equal are numbered in the order of the file: both are kept.
 */
export function toImportEntries(transactions: ParsedOfxTransaction[]): ImportEntry[] {
  const seen = new Map<string, number>();
  const next = (key: string) => {
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    return count;
  };

  return transactions.map((transaction) => {
    const { fitId, description, date, amount } = transaction;
    const analysisId = `${fitId ?? description}-${date.getTime()}-${amount}`;
    const content = [
      fitId ?? "", toDateInputValue(date), date.toTimeString().slice(0, 8), toAmount(amount), normalize(description),
    ].join("|");
    return {
      previewId: `${analysisId}#${next(`preview ${analysisId}`)}`,
      analysisId,
      identity: `${content}#${next(content)}`,
      transaction,
    };
  });
}

/** Entries of the file that were already imported, by previewId. Each saved entry matches only one of them. */
export function findImported(entries: ImportEntry[], existing: Registry[]): Map<string, Registry> {
  const imported = new Map<string, Registry>();
  const byIdentity = new Map<string, Registry>();
  const older: { registry: Registry; matches: (entry: ImportEntry) => boolean }[] = [];
  for (const registry of existing) {
    const info = readImportInfo(registry);
    if (info?.identity) byIdentity.set(info.identity, registry);
    else if (info) older.push({ registry, matches: matchOlder(registry, info) });
  }

  for (const entry of entries) {
    const registry = byIdentity.get(entry.identity);
    if (registry) imported.set(entry.previewId, registry);
  }
  for (const entry of entries) {
    if (imported.has(entry.previewId)) continue;
    const index = older.findIndex(({ matches }) => matches(entry));
    if (index !== -1) imported.set(entry.previewId, older.splice(index, 1)[0].registry);
  }

  // A bank may change the sign of its card files. Only with a fitId: without it a purchase and its refund look the same
  const taken = new Set(imported.values());
  const unsigned = new Map([...byIdentity]
    .filter(([, registry]) => "cardId" in registry && !taken.has(registry))
    .map(([identity, registry]) => [withoutSign(identity), registry]));
  for (const entry of entries) {
    if (imported.has(entry.previewId) || !entry.transaction.fitId) continue;
    const key = withoutSign(entry.identity);
    const registry = unsigned.get(key);
    if (registry) imported.set(entry.previewId, registry);
    unsigned.delete(key);
  }
  return imported;
}

/** The amount comes after the time in the identity. */
const withoutSign = (identity: string) => identity.replace(/(\|\d{2}:\d{2}:\d{2}\|)-/, "$1");

interface ImportInfo {
  identity?: string;
  fitId?: string;
}

/** Accounts store it as text and cards as an object. Null for entries that were not imported. */
function readImportInfo({ relatedInfo }: Registry): ImportInfo | null {
  let info: unknown = relatedInfo;
  if (typeof info === "string") {
    try {
      info = JSON.parse(info);
    } catch {
      // The oldest imports saved only the signature
    }
  }
  if (typeof info === "string") return info.startsWith("ofx:") ? { fitId: fitIdOf(info) } : null;
  if (!info || typeof info !== "object") return null;

  const { source, identity, fitId, signature } = info as Record<string, unknown>;
  if (source !== "ofx" && !identity && !fitId && !signature) return null;
  return {
    identity: typeof identity === "string" ? identity : undefined,
    fitId: typeof fitId === "string" && fitId ? fitId : typeof signature === "string" ? fitIdOf(signature) : undefined,
  };
}

const fitIdOf = (signature: string) => signature.startsWith("ofx:fit:") ? signature.slice("ofx:fit:".length) : undefined;

/** Imports from before the identity: compares what is saved, without the description when there is a fitId. */
function matchOlder({ date, value, description }: Registry, { fitId }: ImportInfo) {
  const day = date instanceof Date ? toDateInputValue(date) : "";
  return ({ transaction }: ImportEntry) =>
    (transaction.fitId ?? undefined) === fitId
    && toDateInputValue(transaction.date) === day
    && toAmount(Math.abs(transaction.amount)) === toAmount(Math.abs(value))
    && (!!fitId || normalize(transaction.description) === normalize(description));
}
