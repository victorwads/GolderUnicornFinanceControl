import { toSignedValue, type DocumentModel, type Transaction } from "@models";
import type { RepoName, Repositories } from "@repositories";

import { getAssistantMessages, getMessagesLocale } from "../assistantMessages";
import { formatLocalDateTime } from "../utils/dateHelpers";
import type { MutationEffect } from "./types";

export type Fields = Record<string, unknown>;

const REFERENCES: Record<string, RepoName> = {
  accountId: "accounts",
  bankId: "banks",
  cardId: "creditCards",
  categoryId: "categories",
  parentId: "categories",
};
const MONEY = new Set(["value", "limit", "initialBalance"]);
/** Shown when deleting: enough to recognize the record. */
const IDENTIFYING_FIELDS = ["value", "date", "accountId", "cardId", "categoryId", "bankId"];

const isTransaction = (record: Fields) => "value" in record && "date" in record;

/** The record as the assistant reads it: signed amounts, local dates and no internal fields. */
export function toAssistantFields(record: Fields, fields: string[] = Object.keys(record)): Fields {
  return Object.fromEntries(
    fields
      .filter((field) => !field.startsWith("_") && record[field] !== undefined)
      .map((field) => {
        const value = record[field];
        if (field === "value" && isTransaction(record)) return [field, toSignedValue(record as unknown as Transaction)];
        return [field, value instanceof Date ? formatLocalDateTime(value) : value];
      })
  );
}

export function isSameValue(a: unknown, b: unknown): boolean {
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  if (typeof a === "object" && a && typeof b === "object" && b) return JSON.stringify(a) === JSON.stringify(b);
  return (a ?? null) === (b ?? null);
}

/** Detects that the record changed while the user was reading the question. */
export function fingerprint(record: DocumentModel): string {
  return JSON.stringify(
    Object.entries(record)
      .filter(([key]) => !key.startsWith("_"))
      .sort(([a], [b]) => a.localeCompare(b))
  );
}

export class ChangePreview {
  private readonly messages = getAssistantMessages();

  constructor(private readonly repositories: Repositories, private readonly entity: string) {}

  create(record: Fields): string {
    return this.ask("create", record, this.describe(record, Object.keys(record)));
  }

  update(before: Fields, after: Fields, changed: string[]): string {
    return this.ask("update", before, changed.map((field) =>
      `• ${this.label(field)}: ${this.format(field, before)} → ${this.format(field, after)}`
    ));
  }

  delete(record: Fields, linked: { entity: string; count: number }[]): string {
    const existing = linked.filter(({ count }) => count > 0);
    return this.ask("delete", record, [
      ...this.describe(record, IDENTIFYING_FIELDS),
      ...existing.map(({ entity, count }) => `• ${this.messages.linked(count, this.entityName(entity))}`),
      ...(existing.length ? [this.messages.linkedKept] : []),
    ]);
  }

  private ask(effect: MutationEffect, record: Fields, details: string[]): string {
    const name = String(record.name || record.description || record.id || "");
    return [
      this.messages.confirm[effect](this.entityName(this.entity), name),
      ...details,
      this.messages.howToConfirm,
    ].join("\n");
  }

  private entityName(entity: string): string {
    return (this.messages.entities as Record<string, string>)[entity] ?? entity;
  }

  private describe(record: Fields, fields: string[]): string[] {
    return fields
      .filter((field) => field !== "id" && !field.startsWith("_") && record[field] !== undefined && record[field] !== null && record[field] !== "")
      .map((field) => `• ${this.label(field)}: ${this.format(field, record)}`);
  }

  private label(field: string): string {
    return this.messages.fields[field] ?? field;
  }

  private format(field: string, record: Fields): string {
    const value = field === "value" && isTransaction(record)
      ? toSignedValue(record as unknown as Transaction)
      : record[field];
    const locale = getMessagesLocale();

    if (value === undefined || value === null || value === "") return this.messages.empty;
    if (typeof value === "boolean") return value ? this.messages.yes : this.messages.no;
    if (value instanceof Date) return value.toLocaleString(locale, { dateStyle: "short", timeStyle: "short" });
    if (MONEY.has(field)) return Number(value).toLocaleString(locale, { style: "currency", currency: "BRL" });
    if (REFERENCES[field]) {
      const repository = this.repositories[REFERENCES[field]] as unknown as { getLocalById(id: string): DocumentModel | undefined };
      return repository.getLocalById(String(value))?.name || String(value);
    }
    return typeof value === "object" ? JSON.stringify(value) : String(value);
  }
}
