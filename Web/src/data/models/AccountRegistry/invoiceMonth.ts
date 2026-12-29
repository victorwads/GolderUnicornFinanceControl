import type { CreditCard } from "../CreditCard";

export interface WithInvoiceTime {
  month: number;
  year: number;
}

type CardDays = Pick<CreditCard, "closingDay" | "dueDay">;

/** Day of a month. Shorter months use their last day. */
function getDay({ year, month }: WithInvoiceTime, day: number): Date {
  return new Date(year, month - 1, Math.min(day, new Date(year, month, 0).getDate()));
}

/** The invoice is named after the month it is due, which may be the one after it closes. */
const monthsUntilDue = ({ closingDay, dueDay }: CardDays) => (dueDay > closingDay ? 0 : 1);

export function addInvoiceMonths({ month, year }: WithInvoiceTime, months: number): WithInvoiceTime {
  const date = new Date(year, month - 1 + months, 1);
  return { month: date.getMonth() + 1, year: date.getFullYear() };
}

/**
 * Invoice suggested for a new purchase, in every screen: the next one to close. On the closing day it
 * already goes to the following one. Banks differ, so the person can always choose another.
 */
export function suggestInvoice(card: CardDays, date: Date): WithInvoiceTime {
  const month = { month: date.getMonth() + 1, year: date.getFullYear() };
  const closesThisMonth = date.getDate() < getDay(month, card.closingDay).getDate();
  return addInvoiceMonths(month, (closesThisMonth ? 0 : 1) + monthsUntilDue(card));
}

export function getInvoiceDates(card: CardDays, invoice: WithInvoiceTime): { closing: Date; due: Date } {
  return {
    closing: getDay(addInvoiceMonths(invoice, -monthsUntilDue(card)), card.closingDay),
    due: getDay(invoice, card.dueDay),
  };
}

interface SavedEntry extends WithInvoiceTime {
  cardId: string;
  date?: Date;
  installment?: { number: number };
}

/**
 * Invoice of a saved purchase after its card or date changed, or undefined to keep the one it has.
 * One different from the suggestion for the old date was chosen by the person, or is older than this rule.
 */
export function suggestChangedInvoice(
  current: SavedEntry, currentCard: CardDays | undefined, next: { card: CardDays & { id: string }; date: Date }
): WithInvoiceTime | undefined {
  // Each installment is one invoice after the previous one
  const suggest = (card: CardDays, date: Date) => (
    addInvoiceMonths(suggestInvoice(card, date), (current.installment?.number ?? 1) - 1)
  );
  if (next.card.id !== current.cardId) return suggest(next.card, next.date);
  if (!currentCard || !current.date?.getTime() || current.date.toDateString() === next.date.toDateString()) return undefined;

  const old = suggest(currentCard, current.date);
  return old.month === current.month && old.year === current.year ? suggest(next.card, next.date) : undefined;
}
