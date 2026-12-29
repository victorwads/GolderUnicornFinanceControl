import { pickTransferLegs } from "@features/record-deletion/services/recordRules";
import { AccountsRegistry, RegistryType, TransferTransaction } from "@models";
import getRepositories from "@repositories";

export interface TransferLegs {
  source: TransferTransaction;
  target: TransferTransaction;
}

export function isTransfer(registry: AccountsRegistry): boolean {
  return registry.type === RegistryType.TRANSFER || !!(registry as Partial<TransferTransaction>).transfer;
}

/**
 * Both sides of a transfer; `legs` is undefined when the link or one of the sides is missing.
 * `mayBeElsewhere`: the other side was not found, but there is no connection to look further.
 */
export async function loadTransferPair(registry: AccountsRegistry) {
  const transferId = (registry as Partial<TransferTransaction>).transfer?.transferId;
  if (!transferId) return { legs: undefined, mayBeElsewhere: false };

  const found = await getRepositories().accountTransactions.loadTransferLegs(registry);
  const legs: TransferLegs | undefined = pickTransferLegs(
    found.filter((leg) => !leg._deletedAt) as TransferTransaction[]
  );
  return { legs, mayBeElsewhere: found.length < 2 && navigator.onLine === false };
}

/** Copies a record so that the one in cache is only replaced after the save. */
export function withChanges<T extends AccountsRegistry>(registry: T, changes: Partial<T>): T {
  return Object.assign(Object.create(Object.getPrototypeOf(registry)), registry, changes);
}
