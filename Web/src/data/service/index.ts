import { getCurrentUser } from "@configs";
import getRepositories, { getBalanceCache, readLocalFinancialMonth, Repositories } from "@repositories";

import { BalanceService, BalanceCache } from "./BalanceService";
import { InvoiceService } from "./InvoiceService";
import TimelineService from "./TimelineService";
import FinancialMonthPeriod from "../utils/FinancialMonthPeriod";

export type Services = {
  timeline: TimelineService;
  balance: BalanceService;
  invoices: InvoiceService;
}

export type ServiceName = keyof Services;
export type InitedServices = {
  [K in ServiceName]: Promise<Services[K]>
}

export type ServicesInstance = {
  uid: string;
  instances: Services
}
let servicesInstances: ServicesInstance | null = null;

export function resetServices(
  uid: string, repositories: Repositories, snapshots: BalanceCache = getBalanceCache()
): Services {
  if (servicesInstances?.uid === uid) return servicesInstances.instances;
  clearServices();

  const { day, mode } = readLocalFinancialMonth();
  const period = new FinancialMonthPeriod(day, mode);
  const { accounts, accountTransactions, creditCardsInvoices, creditCardsTransactions, user } = repositories;

  // The balances wait for the financial month of the person, and follow it when it changes
  const userPeriod = user.getFinancialMonth()
    .catch((error) => console.warn("Could not read the financial month", error));
  const syncPeriod = async (localOnly?: boolean) => {
    if (!localOnly) await userPeriod;
    const { day: cutOffDay, mode: displayType } = readLocalFinancialMonth();
    period.setConfig({ cutOffDay, displayType });
  };

  const instances: Services = {
    timeline: new TimelineService(repositories, period),
    balance: new BalanceService(accounts, accountTransactions, creditCardsInvoices, snapshots, period, syncPeriod),
    invoices: new InvoiceService(creditCardsInvoices, creditCardsTransactions),
  };
  servicesInstances = { uid, instances };
  return instances;
}

export function clearServices(): void {
  servicesInstances = null;
}

export function getServices(): Services {
  const uuid = getCurrentUser()?.uid;
  if (!servicesInstances && uuid) {
    resetServices(uuid, getRepositories());
  }
  if (!servicesInstances) throw new Error("Services not initialized");
  return servicesInstances.instances;
}

export type * from "./TimelineService";
export { getBalanceStatus, sumBalances } from "./BalanceService";
export { getCurrentInvoiceMonth } from "./invoiceRules";
export type { InvoiceMonth, InvoiceSummary } from "./invoiceRules";
