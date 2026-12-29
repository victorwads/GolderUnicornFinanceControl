import type { CreditCard, CreditCardInvoice, CreditCardRegistry } from "@models";
import {
  closeInvoice, getCurrentInvoiceMonth, getInvoiceId, InvoiceMonth, InvoicePayment, InvoiceStateError, InvoiceSummary, payInvoice, reopenInvoice,
  summarizeInvoice, undoInvoicePayment,
} from "./invoiceRules";

type InvoiceMonthResult<Model> = { complete: boolean; items: Model[] };

/** A collection that can read the documents of one invoice month, of every card. */
interface InvoiceMonthRepository<Model> {
  loadInvoiceMonth(year: number, month: number): Promise<InvoiceMonthResult<Model>>;
  addUpdatedEventListenner(listener: () => void): () => void;
}

export interface InvoiceRepository extends InvoiceMonthRepository<CreditCardInvoice> {
  /**
   * Applies a change to the most recent version of the invoice, which may not be the one on the screen.
   * Nothing is written when `change` throws or returns the same object.
   */
  changeInvoice(id: string, change: (current: CreditCardInvoice | undefined) => CreditCardInvoice): Promise<unknown>;
}

export interface MonthInvoices {
  /** False when part of the month is missing on this device: the totals are not reliable. */
  complete: boolean;
  get(cardId: string): InvoiceSummary;
}

const UPDATE_DELAY_MS = 50;

/** Totals and changes of the credit card invoices. Never reads other months than the ones asked. */
export class InvoiceService {
  constructor(
    private invoices: InvoiceRepository,
    private entries: InvoiceMonthRepository<CreditCardRegistry>
  ) {}

  async loadMonth(month: InvoiceMonth): Promise<MonthInvoices> {
    const [invoices, entries] = await Promise.all([
      this.invoices.loadInvoiceMonth(month.year, month.month),
      this.entries.loadInvoiceMonth(month.year, month.month),
    ]);
    return {
      complete: invoices.complete && entries.complete,
      get: (cardId) => summarizeInvoice(cardId, month, invoices.items, entries.items),
    };
  }

  /** Loads and keeps up to date. A failure goes to `onError` and the last result stays valid. */
  watchMonth(month: InvoiceMonth, onChange: (invoices: MonthInvoices) => void, onError: (error: unknown) => void): () => void {
    return this.watch(() => this.loadMonth(month), onChange, onError);
  }

  private watch<Result>(load: () => Promise<Result>, onChange: (result: Result) => void, onError: (error: unknown) => void): () => void {
    let active = true;
    let request = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reload = async () => {
      const current = ++request;
      try {
        const result = await load();
        if (active && current === request) onChange(result);
      } catch (error) {
        if (active && current === request) onError(error);
      }
    };
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(reload, UPDATE_DELAY_MS);
    };
    const disposers = [this.invoices, this.entries].map((repository) => repository.addUpdatedEventListenner(schedule));
    reload();
    return () => {
      active = false;
      clearTimeout(timer);
      disposers.forEach((dispose) => dispose());
    };
  }

  /** The current invoice of each card, by card id. Only cards with different closing days need more than one month. */
  watchCurrent(
    getCards: () => CreditCard[], onChange: (invoices: Map<string, InvoiceSummary>) => void, onError: (error: unknown) => void
  ): () => void {
    return this.watch(async () => {
      const cards = getCards().map((card) => ({ id: card.id, month: getCurrentInvoiceMonth(card) }));
      const months = new Map(cards.map(({ month }) => [`${month.year}-${month.month}`, this.loadMonth(month)]));
      const summaries = await Promise.all(cards.map(async ({ id, month }) => {
        const { complete, get } = await months.get(`${month.year}-${month.month}`)!;
        return complete ? get(id) : undefined;
      }));
      // Without all of a month the total would be wrong
      return new Map(summaries.filter((summary) => summary !== undefined).map((summary) => [summary.cardId, summary]));
    }, onChange, onError);
  }

  /** Closed invoices still to be paid. They do not depend on the entries, which are not read. */
  async loadUnpaid(cardIds: string[], months: InvoiceMonth[]): Promise<{ complete: boolean; invoices: InvoiceSummary[] }> {
    const results = await Promise.all(months.map(async (month) => {
      const { complete, items } = await this.invoices.loadInvoiceMonth(month.year, month.month);
      return { complete, invoices: cardIds.map((cardId) => summarizeInvoice(cardId, month, items, [])) };
    }));
    return {
      complete: results.every(({ complete }) => complete),
      invoices: results.flatMap(({ invoices }) => invoices).filter(({ state, total }) => state === "closed" && total > 0),
    };
  }

  /** Closes an invoice, or changes the total of one already closed. Can be paid in the same step. */
  close(cardId: string, month: InvoiceMonth, total: number, payment?: InvoicePayment): Promise<void> {
    return this.change(cardId, month, (current) => {
      const closed = closeInvoice(current, cardId, month, total);
      return payment ? payInvoice(closed, payment) : closed;
    });
  }

  pay(cardId: string, month: InvoiceMonth, payment: InvoicePayment): Promise<void> {
    return this.change(cardId, month, (current) => payInvoice(current, payment));
  }

  undoPayment(cardId: string, month: InvoiceMonth): Promise<void> {
    return this.change(cardId, month, (current) => undoInvoicePayment(requireInvoice(current)));
  }

  reopen(cardId: string, month: InvoiceMonth): Promise<void> {
    return this.change(cardId, month, (current) => reopenInvoice(requireInvoice(current)));
  }

  private async change(
    cardId: string, month: InvoiceMonth, change: (current: CreditCardInvoice | undefined) => CreditCardInvoice
  ): Promise<void> {
    // An invoice saved before may have another id: without knowing, a second one would be created
    const { complete, items } = await this.invoices.loadInvoiceMonth(month.year, month.month);
    if (!complete) throw new InvoiceStateError("The invoice is not on this device");
    const { invoice } = summarizeInvoice(cardId, month, items, []);
    await this.invoices.changeInvoice(invoice?.id ?? getInvoiceId(cardId, month), change);
  }
}

function requireInvoice(invoice: CreditCardInvoice | undefined): CreditCardInvoice {
  if (!invoice) throw new InvoiceStateError("The invoice was not saved");
  return invoice;
}
