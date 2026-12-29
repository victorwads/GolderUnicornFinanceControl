/** Splits a total in cents. The first installments take the cents that do not divide evenly. */
export function splitInstallments(total: number, count: number): number[] {
  const sign = total < 0 ? -1 : 1;
  const totalCents = Math.round(Math.abs(total) * 100);
  const base = Math.floor(totalCents / count);
  const remainder = totalCents % count;
  return Array.from({ length: count }, (_, index) => (
    sign * (base + (index < remainder ? 1 : 0)) / 100
  ));
}
