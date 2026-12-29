import { WithInvoiceTime, CreditCardInvoice } from "@models";

import getRepositories from ".";
import RepositoryWithCrypt from './RepositoryWithCrypt';
import { Collections } from "../firebase/Collections";
import { Month } from "@utils/FinancialMonthPeriod";

/** Months since year 0, so that December 2026 comes before January 2027. */
const monthIndex = ({ year, month }: WithInvoiceTime) => year * 12 + month - 1;

/** Longest run of months filled without gaps. */
const MAX_VIRTUAL_MONTHS = 240;

export default class CreditCardInvoicesRepository extends RepositoryWithCrypt<CreditCardInvoice> {
  constructor() {
    super(
      "Credit Card Invoice",
      `${Collections.Users}/{userId}/${Collections.CreditCardInvoices}`,
      CreditCardInvoice,
    );
  }

  public getNextInvoice(cardId: string): CreditCardInvoice {
    const currentMonth = Month.fromDate(new Date());
    return this.getCache().find(invoice =>
      invoice.cardId === cardId &&
      invoice.year === currentMonth.year &&
      invoice.month === currentMonth.month
    ) ??
    new CreditCardInvoice(
      '', '', new Date(),
      currentMonth.year, currentMonth.month, 0
    );
  }

  public getInvoices(cardId: string): CreditCardInvoice[] {

    const { creditCardsTransactions: creditCardsRegistries } = getRepositories();

    const invoices = this.getCache()
      .filter((invoice) => invoice.cardId === cardId)
      .sort((a, b) => a.year - b.year || a.month - b.month);

    const registries = creditCardsRegistries.getRegistriesByCard(cardId);
    if (registries.length === 0) return invoices;

    const registryMonths = registries.map(monthIndex);
    const last = Math.max(...registryMonths);
    // Without saved invoices, starts at the oldest entry of the card
    const first = invoices.length > 0
      ? monthIndex(CreditCardInvoicesRepository.getLastInvoiceTime(invoices)) + 1
      : Math.min(...registryMonths);

    // A wrong year in one entry must not create an invoice for every month in between
    const withEntries = last - first > MAX_VIRTUAL_MONTHS ? new Set(registryMonths) : null;

    const futureInvoices = [];
    for (let index = first; index <= last; index++) {
      if (withEntries && !withEntries.has(index)) continue;
      const year = Math.floor(index / 12);
      const month = index % 12 + 1;
      futureInvoices.push(new CreditCardInvoice(
        '', cardId, new Date(year, month - 1, 1), year, month, 0,
      ));
    }

    return [...invoices, ...futureInvoices];
  }

  static getLastInvoiceTime(times: WithInvoiceTime[]): WithInvoiceTime {
    return times.reduce((acc, time) => {
      if (monthIndex(time) > monthIndex(acc)) {
        return { year: time.year, month: time.month };
      }
      return acc;
    }, { year: 0, month: 0 });
  }
}
