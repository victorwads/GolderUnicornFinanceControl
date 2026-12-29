import { CreditCard } from "../CreditCard";
import { CreditCardInvoice } from "../CreditCardInvoice";
import { INVOICE_CATEGORY_ID } from "../internalCategories";
import { Transaction, RegistryType } from "./Transaction";

export class InvoiceTransaction extends Transaction {

  static categoryId = INVOICE_CATEGORY_ID;
  public cardId: string;
  public accountId: string;
  public name: string;

  constructor(
    invoice: CreditCardInvoice,
    card: CreditCard
) {
    if (!invoice.paymentDate || !invoice.paymentAccountId) {
      throw new Error("InvoiceRegistry must have a payment date");
    }
    super(
      'invoice' + invoice.id, RegistryType.INVOICE, true, invoice.paidAmount * -1,
      `Fatura cartão -  ${card.name}`,
      invoice.paymentDate, [], InvoiceTransaction.categoryId
    );
    this.cardId = card.id;
    this.accountId = invoice.paymentAccountId;
    this.name = invoice.name;
  }
}
