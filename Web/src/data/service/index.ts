import { getCurrentUser } from "@configs";
import getRepositories, { CryptoPassRepository, readLocalFinancialMonth, Repositories } from "@repositories";

import { BalanceService, BalanceCache } from "./BalanceService";
import { DeletionService } from "./DeletionService";
import { CategorizationService } from "./CategorizationService";
import { createEmbedderCategoryScorer } from "@features/categorization/infra/embedderCategoryScorer";
import { getActiveSemanticSearch } from "@features/semantic-search";
import { InvoiceService } from "./InvoiceService";
import { ImportService } from "./import/ImportService";
import { SpendingService } from "./SpendingService";
import { SemanticSearchService } from "./SemanticSearchService";
import TimelineService from "./TimelineService";
import { TransferService } from "./TransferService";
import FinancialMonthPeriod from "../utils/FinancialMonthPeriod";

export type Services = {
  timeline: TimelineService;
  balance: BalanceService;
  invoices: InvoiceService;
  spending: SpendingService;
  deletion: DeletionService;
  categorization: CategorizationService;
  transfers: TransferService;
  imports: ImportService;
  semanticSearch: SemanticSearchService;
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
  uid: string, repositories: Repositories, snapshots: BalanceCache = repositories.balanceCache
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

  // Shared by all forms, so category vectors are computed once. Has no effect until the user loads the model
  const semanticScorer = createEmbedderCategoryScorer(() => {
    const search = getActiveSemanticSearch(uid);
    return search?.modelStatus.state === "ready" ? search : null;
  });

  const instances: Services = {
    timeline: new TimelineService(repositories, period),
    balance: new BalanceService(accounts, accountTransactions, creditCardsInvoices, snapshots, period, syncPeriod),
    invoices: new InvoiceService(creditCardsInvoices, creditCardsTransactions, snapshots),
    spending: new SpendingService(accountTransactions, creditCardsTransactions, period),
    deletion: new DeletionService(repositories),
    categorization: new CategorizationService(repositories, semanticScorer),
    transfers: new TransferService(accountTransactions),
    imports: new ImportService(accountTransactions, creditCardsTransactions, repositories.creditCards),
    semanticSearch: new SemanticSearchService(uid, repositories, () => !!CryptoPassRepository.getSyncHash(uid)),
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
export type { CurrentInvoice } from "./InvoiceService";
export { summarizeTransactions } from "./transactionSummary";
export { isTransfer, withChanges, type TransferLegs } from "./TransferService";
export { splitInstallments } from "./installments";
export { findPurchaseSign, getCardEntryKinds, type PurchaseSign } from "./import/ofxCardEntries";
export { toImportEntries, type ImportEntry } from "./import/timelineImportIdentity";
export type { DuplicateAnalysisItem } from "./import/importDuplicates";
export type { ImportType } from "./import/ImportService";
