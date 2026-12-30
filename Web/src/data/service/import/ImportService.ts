import { AccountsRegistry, CreditCardRegistry, RegistryType, suggestInvoice } from "@models";
import type { Repositories } from "@repositories";

import { analyzeOfxDuplicates, type DuplicateAnalysisItem } from "./importDuplicates";
import { toCardValue, type CardEntryKind } from "./ofxCardEntries";
import { findImported, type ImportEntry } from "./timelineImportIdentity";

export type ImportType = "account" | "credit";
type Registry = AccountsRegistry | CreditCardRegistry;

export interface ImportRequest {
  type: ImportType;
  /** The account or the card. */
  targetId: string;
  /** All of the file, and the ones the person chose. */
  entries: ImportEntry[];
  selected: ImportEntry[];
  /** Of the entries of a card file. */
  kinds: Map<string, CardEntryKind> | null;
  fileName: string;
  /** The same entry keeps its id when a failed import is tried again: kept by who asks. */
  ids: Map<string, string>;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** The analysis compares entries up to one day apart. */
function getFileRange(entries: ImportEntry[]) {
  const times = entries.map(({ transaction }) => transaction.date.getTime());
  return {
    start: new Date(times.reduce((a, b) => Math.min(a, b)) - DAY_MS),
    end: new Date(times.reduce((a, b) => Math.max(a, b)) + 2 * DAY_MS),
  };
}

/** Imports the transactions of a bank file into an account or a card. */
export class ImportService {
  constructor(
    private readonly accountTransactions: Repositories["accountTransactions"],
    private readonly creditCardsTransactions: Repositories["creditCardsTransactions"],
    private readonly creditCards: Repositories["creditCards"],
  ) {}

  /**
   * What the account or card already has in the period of the file, whether or not it is in memory.
   * Null when part of the period could not be read: without it, importing could repeat entries.
   */
  private async readExisting(type: ImportType, targetId: string, entries: ImportEntry[]): Promise<Registry[] | null> {
    const range = getFileRange(entries);
    const found: Registry[] = [];
    const { complete } = type === "account"
      ? await this.accountTransactions.walk({ range }, (items) => { found.push(...items.filter(({ accountId }) => accountId === targetId)); })
      : await this.creditCardsTransactions.walk({ range }, (items) => { found.push(...items.filter(({ cardId }) => cardId === targetId)); });
    return complete ? found : null;
  }

  /** What to tell about each entry of the file and which ones start unmarked. Null as readExisting(). */
  async compare(type: ImportType, targetId: string, transactions: ImportEntry[]) {
    const existing = await this.readExisting(type, targetId, transactions);
    if (!existing) return null;

    const imported = findImported(transactions, existing);
    const importedIds = new Set([...imported.values()].map(({ id }) => id));
    // An entry already recognized cannot also be the duplicate of another one of the file
    const analysis = analyzeOfxDuplicates(
      transactions.filter(({ previewId }) => !imported.has(previewId)).map(({ transaction }) => transaction),
      existing.filter(({ id }) => !importedIds.has(id)),
    );
    const autoDeselected = new Set(analysis.autoDeselectedIds);
    const hints: Record<string, DuplicateAnalysisItem> = {};
    const deselected = new Set<string>();
    for (const { previewId, analysisId } of transactions) {
      const matched = imported.get(previewId);
      hints[previewId] = matched
        ? { state: "blocked", reason: Lang.timeline.importOfxAlreadyImported, matched }
        : analysis.byPreviewId[analysisId];
      if (matched || autoDeselected.has(analysisId)) deselected.add(previewId);
    }
    return { hints, deselected };
  }

  private createRegistry(entry: ImportEntry, { type, targetId, kinds, fileName, ids }: ImportRequest): Registry {
    const { identity, previewId, transaction: { amount, date, description, fitId } } = entry;
    const key = `${type} ${targetId} ${previewId}`;
    // An id of the repository tells it the entry is new: the saved balances of before it stay
    const repository = type === "account" ? this.accountTransactions : this.creditCardsTransactions;
    const id = ids.get(key) ?? repository.newId();
    ids.set(key, id);
    const info = { source: "ofx", fileName, fitId: fitId ?? null, identity };

    if (type === "account") {
      return new AccountsRegistry(
        id, RegistryType.ACCOUNT, targetId, Math.round(amount * 100) / 100, description, date, true, [],
        undefined, undefined, JSON.stringify(info),
      );
    }

    const card = this.creditCards.getLocalById(targetId);
    if (!card) throw new Error("Credit card not found");
    const { month, year } = suggestInvoice(card, date);
    return new CreditCardRegistry(
      id, targetId, month, year, date, description, toCardValue(amount, kinds?.get(previewId) ?? "unknown"), [],
      undefined, undefined, info,
    );
  }

  /**
   * Saves what was chosen and is not there yet. Null as readExisting(). A refused save says how much
   * of it stayed; other failures are thrown, with nothing saved.
   */
  async importEntries(request: ImportRequest) {
    const { type, targetId, entries, selected } = request;
    // Read again: something may have been saved since the preview, here or in another device
    const existing = await this.readExisting(type, targetId, entries);
    if (!existing) return null;

    const imported = findImported(entries, existing);
    const registries = selected.filter(({ previewId }) => !imported.has(previewId))
      .map((entry) => this.createRegistry(entry, request));
    const repository = type === "account" ? this.accountTransactions : this.creditCardsTransactions;
    try {
      await (repository.saveAll as (items: typeof registries) => Promise<unknown>).call(repository, registries);
    } catch (error) {
      // It is saved in parts, and the first refused one ends the import
      const saved = registries.filter(({ id }) => repository.getLocalById(id)).length;
      return { error, saved, missing: registries.length - saved };
    }
    return { imported: registries.length, skipped: selected.length - registries.length };
  }
}
