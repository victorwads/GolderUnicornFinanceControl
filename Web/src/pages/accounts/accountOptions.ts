import type { SelectListOption } from "@components/ui/select-list";
import getRepositories from "@repositories";

/**
 * Accounts offered in a form: the active ones and the archived ones that the record being edited
 * already uses.
 */
export function buildAccountOptions(inUse: (string | undefined)[] = []): SelectListOption[] {
  return getRepositories()
    .accounts
    .getCacheWithBank(true)
    .filter((account) => !account.archived || inUse.includes(account.id))
    .map((account) => ({
      label: account.name,
      value: account.id,
      iconUrl: account.bank.logoUrl,
      backgroundColor: account.color,
    }));
}
