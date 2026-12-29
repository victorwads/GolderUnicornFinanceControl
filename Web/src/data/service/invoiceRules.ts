import { addInvoiceMonths, type CreditCard, CreditCardInvoice, type CreditCardRegistry, suggestInvoice, type WithInvoiceTime } from "@models";

export type InvoiceMonth = WithInvoiceTime;

export interface InvoiceSummary {
  cardId: string;
  month: InvoiceMonth;
  state: "open" | "closed" | "paid";
  /**
   * While open, what came from the previous invoice plus the entries. After closing, only the informed
   * value: no change in the entries or in the previous invoice moves it.
   */
  total: number;
  /** Not paid in the previous invoice or, when negative, the credit it left. Read from it, never saved here. */
  carriedOver: number;
  /** What left the account, 0 until it is paid. The rest goes to the next invoice. */
  paidAmount: number;
  entriesTotal: number;
  /**
   * Informed total less what was carried over and the entries: positive for what was not registered,
   * negative when it is more than the total. Only shown, never saved nor counted in categories.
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
  /** May be less or more than the total. */
  amount: number;
}

/** What was asked does not fit the state of the invoice, which another device may have changed. */
export class InvoiceStateError extends Error {}

const toCents = (value: number) => Math.round(value * 100);
const monthKey = ({ year, month }: InvoiceMonth) => `${year}-${String(month).padStart(2, "0")}`;

/** The current invoice of a card is the one a purchase made today goes to. */
export const getCurrentInvoiceMonth = (card: CreditCard, today: Date = new Date()): InvoiceMonth => (
  suggestInvoice(card, today)
);

export const getPreviousMonth = (month: InvoiceMonth) => addInvoiceMonths(month, -1);

/** The same on every device, so that two of them do not create two invoices. */
export const getInvoiceId = (cardId: string, month: InvoiceMonth) => `${cardId}_${monthKey(month)}`;

/** A date at 0 is an imported invoice without a payment date. */
const isPaid = (invoice: CreditCardInvoice) => invoice.paid && !!invoice.paymentDate?.getTime();
const isClosed = (invoice: CreditCardInvoice) => isPaid(invoice) || invoice.closed !== false;

function findInvoices(cardId: string, { year, month }: InvoiceMonth, invoices: CreditCardInvoice[]): CreditCardInvoice[] {
  const rank = (invoice: CreditCardInvoice) => (isPaid(invoice) ? 0 : isClosed(invoice) ? 1 : 2);
  return invoices
    .filter((invoice) => invoice.cardId === cardId && invoice.year === year && invoice.month === month)
    .sort((a, b) => rank(a) - rank(b) || (a.id < b.id ? -1 : 1));
}

/** What an invoice leaves for the next one. */
function getCarriedCents(invoice: CreditCardInvoice): number {
  if (isPaid(invoice)) return toCents(invoice.value) - toCents(invoice.paidAmount);
  // A credit has nothing to be paid. Only when closed here: the ones saved before stay as they were.
  // Anything else without a payment is still to be paid in that invoice
  return invoice.closed === true ? Math.min(toCents(invoice.value), 0) : 0;
}

/**
 * The only place that decides how much an invoice is, for every screen.
 * @param invoices the ones of the month and, for what was carried over, of the previous month. The
 * previous one is enough: its informed total already includes what came before it.
 */
export function summarizeInvoice(
  cardId: string, month: InvoiceMonth, invoices: CreditCardInvoice[], entries: CreditCardRegistry[]
): InvoiceSummary {
  const [invoice, ...duplicates] = findInvoices(cardId, month, invoices);
  const [previous] = findInvoices(cardId, getPreviousMonth(month), invoices);
  const carriedCents = previous ? getCarriedCents(previous) : 0;

  const ownEntries = entries.filter((entry) => entry.cardId === cardId && entry.year === month.year && entry.month === month.month);
  const entriesCents = ownEntries.reduce((sum, { value }) => sum + toCents(value), 0);
  const state = !invoice || !isClosed(invoice) ? "open" : isPaid(invoice) ? "paid" : "closed";
  const knownCents = carriedCents + entriesCents;
  const totalCents = state === "open" ? knownCents : toCents(invoice.value);
  return {
    cardId, month, state, invoice, duplicates,
    entries: ownEntries,
    total: totalCents / 100,
    entriesTotal: entriesCents / 100,
    carriedOver: carriedCents / 100,
    paidAmount: state === "paid" ? toCents(invoice.paidAmount) / 100 : 0,
    difference: (totalCents - knownCents) / 100,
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
  // What left the account stays the same: only the payment itself changes it
  if (isPaid(current)) return change(current, { value, paidValue: current.paidAmount, closed: true });
  return change(current, { value, closed: true });
}

function withPayment(invoice: CreditCardInvoice, { accountId, date, amount }: InvoicePayment): CreditCardInvoice {
  if (!accountId || !date.getTime() || !(toCents(amount) > 0)) throw new InvoiceStateError("Invalid payment");
  const paidValue = toCents(amount) / 100;
  const isSame = isPaid(invoice) && invoice.paymentAccountId === accountId
    && invoice.paymentDate!.getTime() === date.getTime() && toCents(invoice.paidAmount) === toCents(paidValue);
  return isSame ? invoice : change(invoice, { paymentAccountId: accountId, paymentDate: date, paidValue, closed: true });
}

export function payInvoice(current: CreditCardInvoice | undefined, payment: InvoicePayment): CreditCardInvoice {
  if (!current || !isClosed(current)) throw new InvoiceStateError("Only a closed invoice can be paid");
  const paid = withPayment(current, payment);
  if (isPaid(current) && paid !== current) throw new InvoiceStateError("Already paid");
  return paid;
}

export function changeInvoicePayment(current: CreditCardInvoice, payment: InvoicePayment): CreditCardInvoice {
  if (!isPaid(current)) throw new InvoiceStateError("Not paid");
  return withPayment(current, payment);
}

export function undoInvoicePayment(current: CreditCardInvoice): CreditCardInvoice {
  if (!isPaid(current)) return current;
  return change(current, { paymentAccountId: undefined, paymentDate: undefined, paidValue: undefined, closed: true });
}

export function reopenInvoice(current: CreditCardInvoice): CreditCardInvoice {
  if (isPaid(current)) throw new InvoiceStateError("Undo the payment first");
  return isClosed(current) ? change(current, { closed: false }) : current;
}
