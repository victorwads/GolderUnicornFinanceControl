import { getCurrentUser } from "@configs";
import { ProjectStorage } from '@utils/ProjectStorage';
import getRepositories, { Repositories } from "@repositories";

import { BalanceService } from "./BalanceService";
import TimelineService from "./TimelineService";
import FinancialMonthPeriod from "../utils/FinancialMonthPeriod";

export type Services = {
  timeline: TimelineService;
  balance: BalanceService;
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
let unsubscribeAll: (() => void) | null = null;

export function resetServices(uid: string, repositories: Repositories): Services {
  if (servicesInstances?.uid === uid) return servicesInstances.instances;

  const cutOff = parseInt(ProjectStorage.get('financeDay') || '1');
  const mode = (ProjectStorage.get('financeMode') as "start" | "next") || 'start';
  const period = new FinancialMonthPeriod(cutOff, mode);

  const timeline = new TimelineService(repositories, period);
  const instances: Services = {
    timeline,
    balance: new BalanceService(repositories.accounts, timeline, period),
  };

  // Repositories notify after their cache changed: local edits, deletions and synced documents.
  // The balance is rebuilt in a single pass on the next read, whatever month or account changed.
  const invalidateFrom = () => {
    instances.balance.invalidateFrom();
  }
  const subscriptions = [
    repositories.accounts.addUpdatedEventListenner(invalidateFrom),
    repositories.accountTransactions.addUpdatedEventListenner(invalidateFrom),
    repositories.creditCardsInvoices.addUpdatedEventListenner(invalidateFrom),
  ]

  servicesInstances = { uid, instances };
  unsubscribeAll = () => {
    subscriptions.forEach((un) => un());
    unsubscribeAll = null;
  }
  return instances;
}

export function clearServices(): void {
  servicesInstances = null;
  unsubscribeAll?.();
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
