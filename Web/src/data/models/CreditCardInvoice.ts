import { DocumentModel } from './DocumentModel';

/**
 * What left the account. Invoices saved before partial payments, which do not have `closed`, always
 * counted their whole value: their paidValue may come from an import and was never used.
 */
export function getInvoicePaidAmount({ value, paidValue, closed }: Pick<CreditCardInvoice, "value" | "paidValue" | "closed">): number {
  return closed === undefined ? value : paidValue ?? 0;
}

/** "AAAA-MM" of an invoice. */
export const getInvoiceMonthKey = ({ year, month }: { year: number; month: number }) => `${year}-${String(month).padStart(2, '0')}`;

/** Document of the cache of balances with the totals of the purchases of a card, by invoice month, in cents. */
export const CARD_CACHE_PREFIX = 'card_';

export class CreditCardInvoice extends DocumentModel {
  constructor(
    public id: string,
    public cardId: string,
    public invoiceDate: Date,
    public year: number,
    public month: number,
    public value: number,
    public paymentDate?: Date,
    public paymentAccountId?: string,
    public paidValue?: number,
    public importInfo?: string,
    /** False after the person reopened it. A saved invoice without this field is closed. */
    public closed?: boolean
  ) {
    super(id);
  }

  public get name(): string {
    return CreditCardInvoice.makeName(this.year, this.month);
  }

  public get paid(): boolean {
    return this.paidValue !== undefined && !!this.paymentAccountId && !!this.paymentDate;
  }

  public get paidAmount(): number {
    return getInvoicePaidAmount(this);
  }

  public static nowName(): string {
    const now = new Date();
    return CreditCardInvoice.makeName(now.getFullYear(), now.getMonth() + 1);
  }

  private static makeName(year: number, month: number): string {
    return year + String(month).padStart(2, '0');
  }
}
