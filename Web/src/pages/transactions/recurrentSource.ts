import type { RecurrentTransactionMetadata } from "@models";

/** Account or card of a recurrence. Old records kept that id in `recurrentId`. */
export function getRecurrentSourceId(metadata?: RecurrentTransactionMetadata): string {
  const sourceId = metadata?.isCreditCard ? metadata.cardId : metadata?.accountId;
  return sourceId || metadata?.recurrentId || "";
}
