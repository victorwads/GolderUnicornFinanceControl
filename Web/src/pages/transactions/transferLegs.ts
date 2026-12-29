import { AccountsRegistry, RegistryType, TransferTransaction } from "@models";
import getRepositories from "@repositories";

export interface TransferLegs {
  source: TransferTransaction;
  target: TransferTransaction;
}

export function isTransfer(registry: AccountsRegistry): boolean {
  return registry.type === RegistryType.TRANSFER || !!(registry as Partial<TransferTransaction>).transfer;
}

/** Both sides of a transfer, or undefined when the link or one of the sides is missing. */
export function findTransferLegs(registry: AccountsRegistry): TransferLegs | undefined {
  const transferId = (registry as Partial<TransferTransaction>).transfer?.transferId;
  if (!transferId) return undefined;

  const legs = (getRepositories().accountTransactions.getCache() as Partial<TransferTransaction>[])
    .filter((item) => item.transfer?.transferId === transferId) as TransferTransaction[];
  // The sign tells the real direction of the money.
  const source = legs.find((leg) => leg.value < 0);
  const target = legs.find((leg) => leg.value > 0);
  return legs.length === 2 && source && target ? { source, target } : undefined;
}

/** Copies a record so that the one in cache is only replaced after the save. */
export function withChanges<T extends AccountsRegistry>(registry: T, changes: Partial<T>): T {
  return Object.assign(Object.create(Object.getPrototypeOf(registry)), registry, changes);
}
