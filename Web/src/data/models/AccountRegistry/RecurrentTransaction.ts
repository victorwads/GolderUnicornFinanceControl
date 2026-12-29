import ModelContext from "../metadata/ModelContext";
import { Transaction, RegistryType } from "./Transaction";
import { toStoredValue } from "./signedValue";
import { ModelMetadata } from "../metadata";

export type RecurrentTransactionType = "monthly";

export type RecurrentTransactionMetadata = {
  recurrentId: string;
  recurrentType: RecurrentTransactionType;
  recurrentDay: number;
} & (
  | {
      isCreditCard: true;
      cardId: string;
    }
  | {
      isCreditCard: false;
      accountId: string;
    }
);

function getRegistryTypeFromRecurrentMetadata(metadata?: Partial<RecurrentTransactionMetadata>) {
  return metadata?.isCreditCard ? RegistryType.CREDIT_RECURRENT : RegistryType.ACCOUNT_RECURRENT;
}

export class RecurrentTransaction extends Transaction {
  constructor(
    id: string = "",
    public recurrentMetadata: RecurrentTransactionMetadata = {
      isCreditCard: false,
      accountId: "",
      recurrentId: "",
      recurrentType: "monthly",
      recurrentDay: 1,
    },
    value: number = 0,
    description: string = "",
    date: Date = new Date(),
    categoryId?: string,
    observation?: string,
    tags: string[] = [],
  ) {
    super(
      id,
      getRegistryTypeFromRecurrentMetadata(recurrentMetadata),
      false,
      value,
      description,
      date,
      tags,
      categoryId,
      observation
    );
  }

  static metadata2: ModelMetadata<
    RecurrentTransaction & { accountId?: string; cardId?: string; recurrencyDay: number }
  > = {
    aiToolCreator: {
      description: "Register recurrent expenses in checking account or credit card. Used for entries that repeat monthly, such as subscriptions, fixed bills, etc.",
      properties: {
        ...Transaction.metadataBase.aiToolCreator.properties,
        value: {
          type: "number",
          description: "Signed amount, for both accounts and credit cards: negative for expenses/purchases and positive for income/refunds. Searches return the value in this same convention. Zero is not accepted.",
        },
        accountId: {
          type: "string",
          description: "ID of the current account if the recurrent entry will be debit",
        },
        cardId: {
          type: "string",
          description: "ID of the credit card if the recurrent entry will be credit",
        },
        recurrencyDay: {
            type: "number",
            description: "Day of the month when the recurrence occurs (1-31).",
        },
      },
      required: [ "value", "description", "date", "categoryId", "recurrencyDay" ],
      clearable: ["observation"],
    },
    from: (params, repositories, update, oldData) => {
      if (update) {
        // TODO: fix update logic with metadata update
        
        const updateableFields = ['categoryId', 'description', 'observation', 'value'];
        const hasNotUpdatableField =  undefined !== Object
          .keys(params)
          .find(k => !updateableFields.includes(k) && k !== 'id');

        if(hasNotUpdatableField) {
          return { success: false, errors: `The only supported fields for update are: ${updateableFields.join(", ")}.
            Informe the user that the other fields are not updatable yet on assistant, but they will become available soon.`
          };
        }
      }

      const { assignId, assignCategory, assignString, assignNumber, assignDate, toResult, data, errors } = new ModelContext(
        RecurrentTransaction,
        update,
        RecurrentTransaction.metadata2.aiToolCreator.clearable
      );

      assignCategory("categoryId", repositories.categories, params.categoryId);
      assignDate("date", params.date);
      assignString("description", params.description);
      assignString("observation", params.observation);

      const value = assignNumber("value", params.value);
      if (value === 0) errors.push("The value must be different from zero.");

      if (update) {
        if (value !== undefined) {
          const current = oldData ?? repositories.recurrentTransactions.getLocalById(String((params as { id?: unknown }).id));
          if (!current) errors.push("The recurrent transaction to update was not found.");
          else data.value = toStoredValue(value, current.recurrentMetadata?.isCreditCard ?? false);
        }
        return toResult();
      }

      const account = assignId(null, repositories.accounts, params.accountId);
      const card = assignId(null, repositories.creditCards, params.cardId);
      const day = assignNumber(null, params.recurrencyDay, 1, 31);

      if (!params.accountId === !params.cardId) errors.push("Only accountId or cardId must be provided.");
      if (errors.length > 0 || value === undefined || day === undefined || !(account || card)) {
        if (errors.length === 0) errors.push("The value and recurrencyDay fields are required.");
        return toResult();
      }

      const recurrentMetadata: RecurrentTransactionMetadata = {
        recurrentId: crypto.randomUUID(),
        recurrentType: "monthly",
        recurrentDay: day,
        ...(card ? { isCreditCard: true, cardId: card.id } : { isCreditCard: false, accountId: account!.id }),
      };
      data.value = toStoredValue(value, recurrentMetadata.isCreditCard);

      return toResult(() => ({
        type: getRegistryTypeFromRecurrentMetadata(recurrentMetadata),
        recurrentMetadata,
      }));
    },
  };
}
