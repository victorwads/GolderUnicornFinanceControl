import { toSignedValue, type DocumentModel, type Transaction, type WithInvoiceTime } from "@models";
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
  const invoice = "cardId" in record && fields.some((field) => field === "month" || field === "year")
    ? { invoice: formatInvoice(record as unknown as WithInvoiceTime) }
    : {};
  return Object.fromEntries([
    ...fields
      .filter((field) => !field.startsWith("_") && record[field] !== undefined)
      .map((field) => {
        const value = record[field];
        if (field === "value" && isTransaction(record)) return [field, toSignedValue(record as unknown as Transaction)];
        return [field, value instanceof Date ? formatLocalDateTime(value) : value];
      }),
    ...Object.entries(invoice),
  ]);
}

/** The date or the card of a purchase changed and its invoice did not: the person must know it. */
export function keepsInvoice(record: Fields, changed: string[]): boolean {
  return "cardId" in record && "month" in record
    && (changed.includes("date") || changed.includes("cardId"))
    && !changed.includes("month") && !changed.includes("year");
}

/** How the assistant reads the invoice of a card entry, YYYY-MM. */
export function formatInvoice({ month, year }: WithInvoiceTime): string {
  return `${year}-${String(month).padStart(2, "0")}`;
}

export function isSameValue(a: unknown, b: unknown): boolean {
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  if (typeof a === "object" && a && typeof b === "object" && b) return JSON.stringify(a) === JSON.stringify(b);
  return (a ?? null) === (b ?? null);
}

export function describeDownload(entities: string[], range?: { from: Date; to: Date }): string {
  const messages = getAssistantMessages();
  const names = entities.map((entity) => (messages.entities as Record<string, string>)[entity] ?? entity).join(", ");
  const toDay = (date: Date) => date.toLocaleDateString(getMessagesLocale());
  return [
    messages.download(names, range && { from: toDay(range.from), to: toDay(range.to) }),
    messages.howToConfirm,
  ].join("\n");
}

export class ChangePreview {
  private readonly messages = getAssistantMessages();

  constructor(private readonly repositories: Repositories, private readonly entity: string) {}

  create(record: Fields): string {
    return this.ask("create", record, this.describe(record, Object.keys(record)));
  }

  update(before: Fields, after: Fields, changed: string[]): string {
    return this.ask("update", before, [
      ...changed.map((field) => `• ${this.label(field)}: ${this.format(field, before)} → ${this.format(field, after)}`),
      ...(keepsInvoice(after, changed) ? [`• ${this.messages.invoiceKept(formatInvoice(after as unknown as WithInvoiceTime))}`] : []),
    ]);
  }

  delete(record: Fields, linked: { entity: string; count: number }[]): string {
    const existing = linked.filter(({ count }) => count > 0);
    return this.ask("delete", record, [
      ...this.describe(record, IDENTIFYING_FIELDS),
      ...existing.map(({ entity, count }) => `• ${this.messages.linked(count, this.entityName(entity))}`),
      ...(existing.length ? [this.messages.linkedKept] : []),
    ]);
  }

  private ask(effect: Exclude<MutationEffect, "download">, record: Fields, details: string[]): string {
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
