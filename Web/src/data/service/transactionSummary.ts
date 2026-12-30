import { AccountsRegistry, RegistryType, RegistryWithDetails, TransferTransaction } from "@models";

const toCents = (value: number) => Math.round(value * 100);

/**
 * Income and expenses of the displayed entries. A transfer between displayed accounts is neither:
 * it only counts when the money enters or leaves them.
 */
export function summarizeTransactions(
  items: RegistryWithDetails[],
  isDisplayedAccount: (accountId: string) => boolean,
  isSingleAccount: boolean
): { income: number; expense: number } {
  let income = 0;
  let expense = 0;
  // Imported transfers have no link between their sides: they are paired by day and amount.
  const unlinked = new Map<string, number>();

  for (const { registry } of items) {
    const cents = toCents(registry.value);
    if (registry.type === RegistryType.TRANSFER && !isSingleAccount) {
      const { transfer } = registry as AccountsRegistry & Partial<TransferTransaction>;
      if (transfer) {
        if (isDisplayedAccount(transfer.sourceAccountId) && isDisplayedAccount(transfer.targetAccountId)) continue;
      } else {
        const key = `${registry.date?.toDateString()}|${Math.abs(cents)}`;
        unlinked.set(key, (unlinked.get(key) ?? 0) + cents);
        continue;
      }
    }
    if (cents > 0) income += cents;
    else expense -= cents;
  }

  for (const cents of unlinked.values()) {
    if (cents > 0) income += cents;
    else expense -= cents;
  }
  return { income: income / 100, expense: expense / 100 };
}
