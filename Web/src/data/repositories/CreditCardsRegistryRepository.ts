import { CARD_CACHE_PREFIX, CreditCardInvoice, CreditCardRegistry, getInvoiceMonthKey } from "@models";

import BalanceAffectingRepository, { BalanceEffect } from "./BalanceAffectingRepository";
import type BalanceCacheRepository from "./BalanceCacheRepository";
import { Collections } from "../firebase/Collections";

/** Every write also discards the saved total of its card in its invoice month. */
export default class CreditCardsRegistryRepository extends BalanceAffectingRepository<CreditCardRegistry> {
  protected override readonly dateField = 'date';
  protected override readonly balanceFields = ['cardId', 'year', 'month', 'value', '_deletedAt'];

  constructor(balanceCache: BalanceCacheRepository) {
    super(
      balanceCache,
      "Credit Card Registry",
      `${Collections.Users}/{userId}/${Collections.CreditCardRegistries}`,
      CreditCardRegistry
    );
  }

  protected override getBalanceEffect({ value }: CreditCardRegistry): BalanceEffect {
    return { value };
  }

  protected override getCacheKey({ cardId, year, month }: CreditCardRegistry): string | undefined {
    return cardId ? `${CARD_CACHE_PREFIX}${cardId}/${getInvoiceMonthKey({ year, month })}` : undefined;
  }

  public getRegistriesByCard(cardId: string): CreditCardRegistry[] {
    return this.getCache().filter((registry) => registry.cardId === cardId);
  }

  public getRegistriesByInvoice(
    invoice: CreditCardInvoice
  ): CreditCardRegistry[] {
    return this.getRegistriesByCard(invoice.cardId).filter(
      (registry) =>
        registry.year === invoice.year && registry.month === invoice.month
    );
  }
}
