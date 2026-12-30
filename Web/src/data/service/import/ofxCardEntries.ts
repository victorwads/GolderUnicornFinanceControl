import type { ParsedOfxTransaction } from "@features/tabs/timeline/ofxParser";
import type { ImportEntry } from "./timelineImportIdentity";

/** Credit: a refund, a reversal or anything that reduces the invoice. Payment: of an invoice, never imported. */
export type CardEntryKind = "purchase" | "credit" | "payment" | "unknown";
/** Sign of the purchases. By type: every amount has the same sign, and only the bank's type tells them apart. */
export type PurchaseSign = "negative" | "positive" | "byType" | "unknown";

/**
 * Types that tell the direction. The others do not: PAYMENT is used by some banks for purchases, and
 * interest may be charged or received.
 */
const DEBIT_TYPES = new Set(["DEBIT", "FEE", "SRVCHG", "ATM", "POS", "CASH", "CHECK", "DIRECTDEBIT"]);
const CREDIT_TYPES = new Set(["CREDIT", "DEP", "DIRECTDEP", "DIV"]);

const REFUND = /\b(estorno|estornad[oa]|reembolso|devolucao|cancelamento|cancelad[oa]|refund|reversal|chargeback|remboursement)\b/;
const PAY = "\\b(pagamento|pagto|pgto|pag|pago|payment|paiement)\\b";
/** Said only by who received the payment of the invoice. */
const RECEIVED = new RegExp(`^${PAY}\\W*$|${PAY}.*\\b(recebido|recibido|efetuado|realizado|antecipado|obrigado|received|thank|recu|merci)\\b|\\bautopay\\b`);
/** Of the invoice when it is a credit. As a debit it is another bill, paid with the card. */
const OF_INVOICE = new RegExp(`${PAY}.*\\b(fatura|factura|cartao|tarjeta|card|carte|debito|on ?line)\\b`);

const normalize = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
const toType = ({ raw }: ParsedOfxTransaction) => (raw.TRNTYPE ?? "").trim().toUpperCase();
/** The name may have only the word, and the memo the details: each one is read alone. */
const says = (pattern: RegExp, { raw, description }: ParsedOfxTransaction) => (
  [description, raw.NAME, raw.MEMO].some((text) => !!text && pattern.test(normalize(text)))
);
const isPaymentReceived = (transaction: ParsedOfxTransaction) => !says(REFUND, transaction) && says(RECEIVED, transaction);

/** What the bank says besides the sign. */
function getDirection(transaction: ParsedOfxTransaction): "debit" | "credit" | undefined {
  if (isPaymentReceived(transaction)) return "credit";
  const type = toType(transaction);
  return DEBIT_TYPES.has(type) ? "debit" : CREDIT_TYPES.has(type) ? "credit" : undefined;
}

/**
 * Banks disagree about the sign of a purchase in card files. The types decide when they agree with each
 * other; otherwise the most common sign, because there are more purchases than credits. Unknown is
 * better than a guess: the person chooses.
 */
export function findPurchaseSign(transactions: ParsedOfxTransaction[]): PurchaseSign {
  const negatives = transactions.filter(({ amount }) => amount < 0).length;
  const positives = transactions.length - negatives;
  const told = transactions.map((transaction) => ({ isNegative: transaction.amount < 0, direction: getDirection(transaction) }))
    .filter(({ direction }) => direction);
  const directions = new Set(told.map(({ direction }) => direction));
  if (negatives === 0 || positives === 0) {
    if (directions.size === 2) return "byType";
    // Credits among others that say nothing: either all are credits or the file has no signs
    if (directions.has("credit") && told.length < transactions.length) return "unknown";
  }

  const votes = new Set(told.map(({ isNegative, direction }) => (isNegative === (direction === "debit") ? "negative" : "positive")));
  if (votes.size === 1) return [...votes][0] as PurchaseSign;
  // The format says that what is spent is negative: the opposite needs more to be believed
  if (negatives > positives) return "negative";
  return negatives > 0 && positives >= 2 * negatives ? "positive" : "unknown";
}

function getKind(transaction: ParsedOfxTransaction, sign: PurchaseSign): CardEntryKind {
  // Whatever the sign: it is never a purchase
  if (isPaymentReceived(transaction)) return "payment";
  if (sign === "unknown") return "unknown";
  const isPayment = !says(REFUND, transaction) && (toType(transaction) === "PAYMENT" || says(OF_INVOICE, transaction));
  const isPurchase = sign === "byType"
    ? getDirection(transaction) === "debit" || (!getDirection(transaction) && !isPayment)
    : (transaction.amount < 0) === (sign === "negative");
  if (isPurchase) return "purchase";
  return isPayment ? "payment" : "credit";
}

export function getCardEntryKinds(entries: ImportEntry[], sign: PurchaseSign): Map<string, CardEntryKind> {
  return new Map(entries.map(({ previewId, transaction }) => [previewId, getKind(transaction, sign)]));
}

/** As saved in a card: a purchase is positive and a credit is negative, whatever the file says. */
export function toCardValue(amount: number, kind: CardEntryKind): number {
  const value = Math.round(Math.abs(amount) * 100) / 100;
  return kind === "credit" || kind === "payment" ? -value : value;
}
