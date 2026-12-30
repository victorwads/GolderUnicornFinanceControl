import BalanceAffectingRepository, { BalanceEffect } from './BalanceAffectingRepository';
import type BalanceCacheRepository from "./BalanceCacheRepository";

import { Collections } from "../firebase/Collections";
import { AccountsRegistry as AccountTransaction, TransferTransaction } from '@models';

/** The two sides of a transfer rarely have different dates. */
const LEG_DISTANCE_MS = 5 * 24 * 60 * 60 * 1000;

export default class AccountTransactionsRepository extends BalanceAffectingRepository<AccountTransaction> {
  constructor(balances: BalanceCacheRepository) {
    super(
      balances,
      "Account Registry",
      `${Collections.Users}/{userId}/${Collections.AccountsRegistries}`,
       AccountTransaction,
      );
  }

  protected override readonly dateField = 'date';
  protected override readonly balanceFields = ['accountId', 'date', 'value', 'paid', '_deletedAt'];

  protected override getBalanceEffect({ accountId, date, value, paid }: AccountTransaction): BalanceEffect {
    return { accountId, date, value, paid };
  }

  /** The two sides of a transfer only make sense together. */
  protected override getAtomicKey(model: AccountTransaction): string | undefined {
    return (model as Partial<TransferTransaction>).transfer?.transferId || undefined;
  }

  /**
   * Both sides of a transfer, or only the given one when the other is not found: nearby dates
   * first, then everything on this device. The transfer id is encrypted and cannot be asked.
   */
  public async loadTransferLegs(leg: AccountTransaction): Promise<AccountTransaction[]> {
    const transferId = this.getAtomicKey(leg);
    if (!transferId) return [leg];
    const legs = new Map<string, AccountTransaction>([[leg.id, leg]]);
    const collect = (items: AccountTransaction[]) => {
      items.filter((item) => this.getAtomicKey(item) === transferId).forEach((item) => legs.set(item.id, item));
      return legs.size < 2 ? undefined : false as const;
    };

    collect(this.getCache());
    if (legs.size < 2 && leg.date) {
      const around = { start: new Date(leg.date.getTime() - LEG_DISTANCE_MS), end: new Date(leg.date.getTime() + LEG_DISTANCE_MS) };
      await this.walkLocal({ range: around }, (items) => collect(items));
      if (legs.size < 2) await this.walk({ range: around }, (items) => collect(items));
    }
    if (legs.size < 2) await this.walkLocal({}, (items) => collect(items));
    return [...legs.values()];
  }

  private _firstRegistryDate: Date = new Date();

  protected override addToCache(model: AccountTransaction): void {
      if ( model.date && model.date < this._firstRegistryDate) {
        this._firstRegistryDate = model.date;
      }
      super.addToCache(model);
  }

  public get firstRegistryDate(): Date {
    return this._firstRegistryDate;
  }
}
