/** Rules about what may be changed or deleted, shared by the screens and the assistant. Reads nothing. */
import { DocumentModel, RegistryType } from "@models";
import type { RepoName } from "@repositories";

import type { LinkedKind } from "../models/deletion";

type Fields = Record<string, unknown>;

export interface RecordLink {
  /** Collection whose records may refer to the account, card or category. */
  entity: LinkedKind;
  pointsTo: (item: DocumentModel, id: string) => boolean;
}

/** Recurrences keep their account or card inside the metadata. */
const link = (entity: LinkedKind, field: string): RecordLink => ({
  entity,
  pointsTo: (item, id) => {
    const fields = item as unknown as Fields;
    return (field in fields ? fields : fields.recurrentMetadata as Fields | undefined)?.[field] === id;
  },
});

/** By the collection of the record being referred to. */
export const RECORD_LINKS: Partial<Record<RepoName, RecordLink[]>> = {
  accounts: [
    link("accountTransactions", "accountId"), link("recurrentTransactions", "accountId"), link("creditCards", "accountId"),
    link("creditCardsInvoices", "paymentAccountId"),
  ],
  creditCards: [
    link("creditCardsTransactions", "cardId"), link("recurrentTransactions", "cardId"), link("creditCardsInvoices", "cardId"),
  ],
  categories: [
    link("accountTransactions", "categoryId"), link("creditCardsTransactions", "categoryId"),
    link("recurrentTransactions", "categoryId"), link("categories", "parentId"),
  ],
};

/** Changing or deleting only one side of a transfer would break the balances. */
export function isTransferSide(record: DocumentModel): boolean {
  const { transfer, type } = record as unknown as Fields;
  return !!transfer || type === RegistryType.TRANSFER;
}

/** The two sides of a transfer, or undefined when they are not exactly one of each. */
export function pickTransferLegs<T extends { value: number }>(legs: T[]): { source: T; target: T } | undefined {
  // The sign tells the real direction of the money.
  const source = legs.find((leg) => leg.value < 0);
  const target = legs.find((leg) => leg.value > 0);
  return legs.length === 2 && source && target ? { source, target } : undefined;
}

/** Detects that a record changed while the user was reading a question about it. */
export function fingerprint(record: DocumentModel): string {
  return JSON.stringify(
    Object.entries(record)
      .filter(([key]) => !key.startsWith("_"))
      .sort(([a], [b]) => a.localeCompare(b))
  );
}
