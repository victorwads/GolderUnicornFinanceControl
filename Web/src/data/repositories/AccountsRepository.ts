import type { DocumentData, DocumentReference } from 'firebase/firestore';

import getRepositories from '.';
import type BalanceSnapshotsRepository from './BalanceSnapshotsRepository';
import RepositoryWithCrypt from './RepositoryWithCrypt';
import { Collections } from '../../data/firebase/Collections'

import { Account, Bank, WithInfoAccount } from '@models';

export default class AccountsRepository extends RepositoryWithCrypt<Account> {

  constructor() {
    super(
      "Account",
      `${Collections.Users}/{userId}/${Collections.Accounts}`,
      Account,
    );
  }

  private balances?: BalanceSnapshotsRepository;

  public setBalanceSnapshots(balances: BalanceSnapshotsRepository): void {
    this.balances = balances;
  }

  public override async set(model: Account | DocumentData, merge?: boolean, update?: boolean): Promise<DocumentReference<Account>> {
    const isNew = !model.id || this.createdIds.has(model.id);
    const result = await super.set(model, merge, update);
    if (isNew) {
      this.balances?.saveOpening(result.id)
        .catch((error) => console.error("Could not save the opening balance", error));
    }
    return result;
  }

  public getCacheWithBank(showArchived: boolean|null = false): WithInfoAccount[] {
    const { banks } = getRepositories();
    return super.getCache()
      .filter(account => showArchived || !account.archived)
      .map(account => {
      const bank = banks.getLocalById(account.bankId);
      return {
        ...account,
        bank: new Bank(
          account.bankId,
          bank?.name || account.name,
          bank?.fullName || bank?.name || account.name,
          bank?.logoUrl
        )
      }
    });
  }
}
