import { addInvoiceMonths, type CreditCard, type CreditCardInvoice, type CreditCardRegistry } from "@models";
import {
  changeInvoicePayment, closeInvoice, getCurrentInvoiceMonth, getInvoiceId, getPreviousMonth, InvoiceMonth, InvoicePayment, InvoiceStateError, InvoiceSummary, payInvoice, reopenInvoice,
  summarizeInvoice, undoInvoicePayment,
} from "./invoiceRules";

type InvoiceMonthResult<Model> = { complete: boolean; items: Model[] };

/** A collection that can read the documents of one invoice month, of every card. */
interface InvoiceMonthRepository<Model> {
  /** `localOnly`: only what is on this device, without waiting for the server. */
  loadInvoiceMonth(year: number, month: number, options?: { localOnly?: boolean }): Promise<InvoiceMonthResult<Model>>;
  addUpdatedEventListenner(listener: () => void): () => void;
}

export interface InvoiceRepository extends InvoiceMonthRepository<CreditCardInvoice> {
  /**
   * Applies a change to the most recent version of the invoice, which may not be the one on the screen.
   * Nothing is written when `change` throws or returns the same object.
   */
  changeInvoice(id: string, change: (current: CreditCardInvoice | undefined) => CreditCardInvoice): Promise<unknown>;
}

export interface CardEntryRepository extends InvoiceMonthRepository<CreditCardRegistry> {
  saveAll(models: CreditCardRegistry[], options?: { merge?: boolean }): Promise<unknown>;
}

export interface MonthInvoices {
  /** False when part of the month is missing on this device: the totals are not reliable. */
  complete: boolean;
  get(cardId: string): InvoiceSummary;
}

const UPDATE_DELAY_MS = 50;

/** Totals and changes of the credit card invoices. Of other months, only the invoice before the one asked. */
export class InvoiceService {
  constructor(
    private invoices: InvoiceRepository,
    private entries: CardEntryRepository
  ) {}

  async loadMonth(month: InvoiceMonth, options?: { localOnly?: boolean }): Promise<MonthInvoices> {
    const previous = getPreviousMonth(month);
    const [previousInvoices, invoices, entries] = await Promise.all([
      this.invoices.loadInvoiceMonth(previous.year, previous.month, options),
      this.invoices.loadInvoiceMonth(month.year, month.month, options),
      this.entries.loadInvoiceMonth(month.year, month.month, options),
    ]);
    return {
      complete: previousInvoices.complete && invoices.complete && entries.complete,
      get: (cardId) => summarizeInvoice(cardId, month, [...previousInvoices.items, ...invoices.items], entries.items),
    };
  }

  /** Loads and keeps up to date. A failure goes to `onError` and the last result stays valid. */
  watchMonth(month: InvoiceMonth, onChange: (invoices: MonthInvoices) => void, onError: (error: unknown) => void): () => void {
    return this.watch(() => this.loadMonth(month), onChange, onError);
  }

  /** @param loadLocal what is on this device, shown until the first answer of the server. */
  private watch<Result>(
    load: () => Promise<Result>, onChange: (result: Result) => void, onError: (error: unknown) => void,
    loadLocal?: () => Promise<Result | undefined>
  ): () => void {
    let active = true;
    let isAnswered = false;
    let request = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reload = async () => {
      const current = ++request;
      const isCurrent = () => active && current === request;
      try {
        const local = isAnswered ? undefined : await loadLocal?.();
        if (local && isCurrent()) onChange(local);
        const result = await load();
        if (!isCurrent()) return;
        isAnswered = true;
        onChange(result);
      } catch (error) {
        if (isCurrent()) onError(error);
      }
    };
    const schedule = () => {
      // What was asked before this change must not be shown after it
      request++;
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

  /**
   * The current invoice of each card, by card id: first the ones on this device, and again when the server
   * answers. Only cards with different closing days need more than one month.
   */
  watchCurrent(
    getCards: () => CreditCard[], onChange: (invoices: Map<string, InvoiceSummary>) => void, onError: (error: unknown) => void
  ): () => void {
    const load = async (localOnly: boolean) => {
      const months = new Map<string, Promise<MonthInvoices>>();
      const summaries = await Promise.all(getCards().map(async (card) => {
        const month = getCurrentInvoiceMonth(card);
        const key = `${month.year}-${month.month}`;
        if (!months.has(key)) months.set(key, this.loadMonth(month, { localOnly }));
        const { complete, get } = await months.get(key)!;
        return complete ? get(card.id) : undefined;
      }));
      // Without all of a month the total would be wrong
      return new Map(summaries.filter((summary) => summary !== undefined).map((summary) => [summary.cardId, summary]));
    };
    return this.watch(() => load(false), onChange, onError, async () => {
      const count = getCards().length;
      const local = await load(true);
      // What is missing here may still come from the server
      return local.size === count ? local : undefined;
    });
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

  changePayment(cardId: string, month: InvoiceMonth, payment: InvoicePayment): Promise<void> {
    return this.change(cardId, month, (current) => changeInvoicePayment(requireInvoice(current), payment));
  }

  undoPayment(cardId: string, month: InvoiceMonth): Promise<void> {
    return this.change(cardId, month, (current) => undoInvoicePayment(requireInvoice(current)));
  }

  reopen(cardId: string, month: InvoiceMonth): Promise<void> {
    return this.change(cardId, month, (current) => reopenInvoice(requireInvoice(current)));
  }

  /**
   * Moves purchases to another invoice, keeping their dates. Closed invoices keep their totals.
   * @param months -1 for the previous invoice and 1 for the next one.
   * @param withFollowing also moves the installments after each one, in its invoice or in later ones.
   * @returns the following installments that stayed, because they already were in an earlier invoice.
   */
  async moveEntries(entries: CreditCardRegistry[], months: number, withFollowing: boolean): Promise<CreditCardRegistry[]> {
    const { current, ...following } = withFollowing ? await this.loadFollowing(entries) : { current: entries, later: [], earlier: [] };
    const moving = new Map(current.map((entry) => [entry.id, entry]));
    following.later.forEach((entry) => moving.set(entry.id, entry));
    const changes = [...moving.values()].map(({ id, month, year }) => ({ id, ...addInvoiceMonths({ month, year }, months) }));
    // Only the fields that change: another device may be editing the rest
    await this.entries.saveAll(changes as CreditCardRegistry[], { merge: true });
    return following.earlier.filter(({ id }) => !moving.has(id));
  }

  private async loadFollowing(entries: CreditCardRegistry[]) {
    const later = new Map<string, CreditCardRegistry>();
    const earlier = new Map<string, CreditCardRegistry>();
    const months = new Map<string, Promise<InvoiceMonthResult<CreditCardRegistry>>>();
    const gone = new Set<string>();
    for (const { id, installment, cardId, month, year } of entries) {
      if (!installment) continue;
      const following = new Set<string>();
      const missing = installment.total - installment.number;
      // One invoice each, with some room for the ones already moved by hand, and then the earlier ones
      const offsets = [...Array(missing + 3).keys(), ...Array.from({ length: installment.total }, (_, index) => -1 - index)];
      for (const offset of offsets) {
        if (following.size >= missing) break;
        const invoice = addInvoiceMonths({ month, year }, offset);
        const key = `${invoice.year}-${invoice.month}`;
        if (!months.has(key)) months.set(key, this.entries.loadInvoiceMonth(invoice.year, invoice.month));
        const { complete, items } = await months.get(key)!;
        if (!complete) throw new InvoiceStateError("The installments are not on this device");
        // Moved or deleted meanwhile, by another device: it is not moved from where it no longer is
        if (offset === 0 && !items.some((item) => item.id === id)) {
          gone.add(id);
          break;
        }
        for (const item of items) {
          if (item.cardId !== cardId || item.installment?.groupId !== installment.groupId) continue;
          if (item.installment.number <= installment.number || following.has(item.id)) continue;
          following.add(item.id);
          (offset < 0 ? earlier : later).set(item.id, item);
        }
      }
    }
    return { current: entries.filter(({ id }) => !gone.has(id)), later: [...later.values()], earlier: [...earlier.values()] };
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
