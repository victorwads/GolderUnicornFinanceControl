import { RegistryType, type Transaction } from "./Transaction";

/**
 * Signed values, used by the assistant for every entry: negative is an expense, positive is an income.
 * Card entries are stored with the opposite sign: positive is a purchase, negative is a refund.
 */
export function toStoredValue(signedValue: number, isCreditCard: boolean): number {
  return isCreditCard && signedValue !== 0 ? -signedValue : signedValue;
}

/** Reads a stored entry in the signed convention. Inverse of `toStoredValue`. */
export function toSignedValue(transaction: Transaction): number {
  const { recurrentMetadata } = transaction as { recurrentMetadata?: { isCreditCard?: boolean } };
  // The metadata comes first: old card recurrences may have been saved with the account type.
  const isCreditCard = recurrentMetadata?.isCreditCard ?? transaction.type === RegistryType.CREDIT;
  return toStoredValue(transaction.value, isCreditCard);
}
