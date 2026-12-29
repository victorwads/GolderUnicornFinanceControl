import ModelContext from "../metadata/ModelContext";
import { ModelMetadata } from "../metadata";
import { Transaction, RegistryType } from "./Transaction";
import { CreditCard } from "../CreditCard";
import { toStoredValue } from "./signedValue";

export interface WithInvoiceTime {
  month: number;
  year: number;
}

/** Links the entries created from one purchase paid in installments. */
export interface CreditCardInstallment {
  groupId: string;
  number: number;
  total: number;
}

export class CreditCardRegistry extends Transaction implements WithInvoiceTime {
  constructor(
    id: string,
    public cardId: string,
    public month: number, public year: number, date: Date,
    description: string,
    value: number,
    tags: string[] = [],
    categoryId?: string,
    observation?: string,
    importInfo?: any,
    public installment?: CreditCardInstallment
  ) { 
    super(id, RegistryType.CREDIT, true, value, description, date, tags, categoryId, observation, importInfo);
  }

  static calcInvoiceDate(card: CreditCard, date: Date): { month: number; year: number } {
    const monthsAhead = card.closingDay > date.getDate() ? 1 : 2;
    return CreditCardRegistry.addInvoiceMonths(
      { month: date.getMonth() + 1, year: date.getFullYear() },
      monthsAhead
    );
  }

  static addInvoiceMonths({ month, year }: WithInvoiceTime, months: number): WithInvoiceTime {
    const date = new Date(year, month - 1 + months, 1);
    return { month: date.getMonth() + 1, year: date.getFullYear() };
  }

  static metadata: ModelMetadata<CreditCardRegistry & { invoiceMonth: any, invoiceYear: any }> = {
    aiToolCreator: {
      description: "Registra um lançamento vinculado a um cartão de crédito. sempre valide se o usuário comprou mesmo no crédito ou para débito a ferramenta adequada.",
      properties: {
        ...Transaction.metadataBase.aiToolCreator.properties,
        value: {
          type: "number",
          description: "Valor numérico do lançamento no cartão: negativo para compras/despesas e positivo para estornos/créditos. As buscas retornam o valor nesta mesma convenção.",
        },
        cardId: {
          type: "string",
          description: "Identificador do cartão responsável pelo lançamento.",
        },
        invoiceMonth: {
          type: "number",
          description: "Mês de referência da fatura (1-12). Se omitido, será derivado da data.",
        },
        invoiceYear: {
          type: "number",
          description: "Ano de referência da fatura. Se omitido, será derivado da data.",
        },
      },
      required: ["cardId", "value", "description", "date"],
      clearable: ["categoryId", "observation"],
    },
    from: (params, repositories, update, oldData) => {
      const { assignId, assignCategory, assignString, assignNumber, assignDate, toResult, data, errors } = new ModelContext(
        repositories.creditCardsTransactions.modelClass,
        update,
        CreditCardRegistry.metadata.aiToolCreator.clearable
      );
      const creditCard = assignId("cardId", repositories.creditCards, params.cardId);
      assignCategory("categoryId", repositories.categories, params.categoryId);
      assignDate("date", params.date)
      const value = assignNumber("value", params.value);
      if (value !== undefined) data.value = toStoredValue(value, true);
      assignNumber("month", params.invoiceMonth, 1, 12);
      assignNumber("year", params.invoiceYear, 1900);
      assignString("description", params.description);
      assignString("observation", params.observation);
      
      const date = data.date as Date | undefined;
      if (date && Number.isNaN(date.getTime())) errors.push("Invalid date.");
      if (!date || errors.length > 0) return toResult();

      if (update) {
        const current = oldData ?? repositories.creditCardsTransactions.getLocalById(String((params as { id?: unknown }).id));
        const card = creditCard ?? repositories.creditCards.getLocalById(current?.cardId);
        const dateChanged = current?.date?.getTime() !== date.getTime();
        if (card && dateChanged && !data.month && !data.year) {
          const { month, year } = CreditCardRegistry.addInvoiceMonths(
            CreditCardRegistry.calcInvoiceDate(card, date),
            (current?.installment?.number ?? 1) - 1
          );
          data.month = month;
          data.year = year;
        }
      } else if (creditCard && (!data.month || !data.year)) {
        const { month, year } = CreditCardRegistry.calcInvoiceDate(creditCard, date);
        if (!data.month) data.month = month;
        if (!data.year) data.year = year;
      }

      return toResult();
    },
  };
}
