import type { SelectListOption } from "@components/ui/select-list";
import getRepositories from "@repositories";

/**
 * Cards offered in a form: the active ones and the archived ones that the record being edited
 * already uses.
 */
export function buildCardOptions(inUse: (string | undefined)[] = []): SelectListOption[] {
  return getRepositories()
    .creditCards
    .getCacheWithBank()
    .filter((card) => !card.archived || inUse.includes(card.id))
    .map((card) => ({ label: card.name, value: card.id, iconUrl: card.bank.logoUrl }))
    .sort((left, right) => left.label.localeCompare(right.label));
}
