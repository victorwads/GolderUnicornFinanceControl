/**
 * Costs of the assistant are often fractions of a cent: below one cent it says so, as rounding
 * would show nothing was spent.
 */
export function formatAiCost(value: number, locale: string = CurrentLangInfo.short): string {
  const format = (amount: number) => amount.toLocaleString(locale, { style: "currency", currency: "BRL" });
  if (!Number.isFinite(value) || value <= 0) return format(0);
  return value < 0.01 ? `< ${format(0.01)}` : format(value);
}
