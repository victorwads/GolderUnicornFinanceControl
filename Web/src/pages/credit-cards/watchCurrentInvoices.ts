import { retryWhileMissing } from "@pages/core/retryWhileMissing";
import getRepositories from "@repositories";
import { getServices, type InvoiceSummary } from "@services";

/**
 * The current invoice of each card, following the cards and what changes in the invoices. Null while it is
 * not on this device, and then it is asked again when the internet is back.
 */
export function watchCurrentInvoices(onChange: (invoices: Map<string, InvoiceSummary | null>) => void): () => void {
  const { creditCards } = getRepositories();
  /** What decides which invoice is the current one of each card. */
  const describeCards = () => JSON.stringify(creditCards.getCache().map(({ id, closingDay, dueDay }) => [id, closingDay, dueDay]));
  let cards = "";
  let stop = () => {};
  const start = () => {
    cards = describeCards();
    stop();
    stop = getServices().invoices.watchCurrent(() => creditCards.getCache(), (found) => {
      const invoices = new Map(creditCards.getCache().map(({ id }) => [id, found.get(id) ?? null]));
      retry.setMissing([...invoices.values()].includes(null));
      onChange(invoices);
    }, (error) => {
      console.error("Could not load the invoices", error);
      retry.setMissing(true);
    });
  };
  const retry = retryWhileMissing(start);

  start();
  const stopCards = creditCards.addUpdatedEventListenner(() => { if (describeCards() !== cards) start(); });
  return () => {
    retry.stop();
    stop();
    stopCards();
  };
}
