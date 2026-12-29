import { type CreditCard, CreditCardInvoice, CreditCardRegistry } from "@models";

export interface InvoiceMonth {
  year: number;
  month: number;
}

export interface InvoiceSummary {
  cardId: string;
  month: InvoiceMonth;
  state: "open" | "closed" | "paid";
  /** What the person owes: the sum of the entries while open, the informed total after closing. */
  total: number;
  entriesTotal: number;
  /**
   * Informed total less the entries: positive for what was not registered, negative when the entries
   * are more than the total. Only shown, never saved nor counted in categories.
   */
  difference: number;
  /** The real entries of the invoice. */
  entries: CreditCardRegistry[];
  invoice?: CreditCardInvoice;
  /** Other invoices saved for the same card and month. */
  duplicates: CreditCardInvoice[];
}

export interface InvoicePayment {
  accountId: string;
  date: Date;
}

/** What was asked does not fit the state of the invoice, which another device may have changed. */
export class InvoiceStateError extends Error {}

const toCents = (value: number) => Math.round(value * 100);
const monthKey = ({ year, month }: InvoiceMonth) => `${year}-${String(month).padStart(2, "0")}`;

/** The current invoice of a card is the one a purchase made today goes to. */
export const getCurrentInvoiceMonth = (card: CreditCard, today: Date = new Date()): InvoiceMonth => (
  CreditCardRegistry.calcInvoiceDate(card, today)
);

/** Day of the invoice month. Shorter months use their last day. */
export function getInvoiceDay({ year, month }: InvoiceMonth, day: number): Date {
  return new Date(year, month - 1, Math.min(day, new Date(year, month, 0).getDate()));
}

/** The same on every device, so that two of them do not create two invoices. */
export const getInvoiceId = (cardId: string, month: InvoiceMonth) => `${cardId}_${monthKey(month)}`;

/** A date at 0 is an imported invoice without a payment date. */
const isPaid = (invoice: CreditCardInvoice) => invoice.paid && !!invoice.paymentDate?.getTime();
const isClosed = (invoice: CreditCardInvoice) => isPaid(invoice) || invoice.closed !== false;

/** The only place that decides how much an invoice is, for every screen. */
export function summarizeInvoice(
  cardId: string, month: InvoiceMonth, invoices: CreditCardInvoice[], entries: CreditCardRegistry[]
): InvoiceSummary {
  const isOfThis = (item: { cardId: string } & InvoiceMonth) => (
    item.cardId === cardId && item.year === month.year && item.month === month.month
  );
  const rank = (invoice: CreditCardInvoice) => (isPaid(invoice) ? 0 : isClosed(invoice) ? 1 : 2);
  const [invoice, ...duplicates] = invoices.filter(isOfThis)
    .sort((a, b) => rank(a) - rank(b) || (a.id < b.id ? -1 : 1));

  const ownEntries = entries.filter(isOfThis);
  const entriesCents = ownEntries.reduce((sum, { value }) => sum + toCents(value), 0);
  const state = !invoice || !isClosed(invoice) ? "open" : isPaid(invoice) ? "paid" : "closed";
  const totalCents = state === "open" ? entriesCents : toCents(invoice.value);
  return {
    cardId, month, state, invoice, duplicates,
    entries: ownEntries,
    total: totalCents / 100,
    entriesTotal: entriesCents / 100,
    difference: (totalCents - entriesCents) / 100,
  };
}

function change(invoice: CreditCardInvoice, changes: Partial<CreditCardInvoice>): CreditCardInvoice {
  return Object.assign(Object.create(Object.getPrototypeOf(invoice)), invoice, changes);
}

/** Closes an open invoice, or changes the total of a closed or paid one. */
export function closeInvoice(
  current: CreditCardInvoice | undefined, cardId: string, month: InvoiceMonth, total: number
): CreditCardInvoice {
  if (!Number.isFinite(total)) throw new InvoiceStateError("Invalid total");
  const value = toCents(total) / 100;
  if (!current) {
    return new CreditCardInvoice(
      getInvoiceId(cardId, month), cardId, new Date(month.year, month.month - 1, 1), month.year, month.month, value,
      undefined, undefined, undefined, undefined, true
    );
  }
  if (isClosed(current) && toCents(current.value) === toCents(value)) return current;
  // There is no partial payment: a paid invoice is always paid in full
  if (isPaid(current)) {
    if (value <= 0) throw new InvoiceStateError("A paid invoice needs a total");
    return change(current, { value, paidValue: value });
  }
  return change(current, { value, closed: true });
}

export function payInvoice(current: CreditCardInvoice | undefined, { accountId, date }: InvoicePayment): CreditCardInvoice {
  if (!accountId || !date.getTime()) throw new InvoiceStateError("Invalid payment");
  if (!current || !isClosed(current)) throw new InvoiceStateError("Only a closed invoice can be paid");
  if (isPaid(current)) {
    if (current.paymentAccountId === accountId && current.paymentDate!.getTime() === date.getTime()) return current;
    throw new InvoiceStateError("Already paid");
  }
  if (toCents(current.value) <= 0) throw new InvoiceStateError("Nothing to pay");
  return change(current, { paymentAccountId: accountId, paymentDate: date, paidValue: current.value, closed: true });
}

export function undoInvoicePayment(current: CreditCardInvoice): CreditCardInvoice {
  if (!isPaid(current)) return current;
  return change(current, { paymentAccountId: undefined, paymentDate: undefined, paidValue: undefined, closed: true });
}

export function reopenInvoice(current: CreditCardInvoice): CreditCardInvoice {
  if (isPaid(current)) throw new InvoiceStateError("Undo the payment first");
  return isClosed(current) ? change(current, { closed: false }) : current;
}
