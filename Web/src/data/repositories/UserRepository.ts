import { deleteField, doc, type DocumentData, type DocumentReference, runTransaction, updateDoc } from 'firebase/firestore';

import { DocumentModel } from '@models';

import { ProjectStorage } from '@utils/ProjectStorage';
import { Collections } from "../firebase/Collections";
import type BalanceCacheRepository from './BalanceCacheRepository';
import {
  deviceTimeZone, FinancialMonthConfig, isValidFinancialMonth, readLocalFinancialMonth, writeLocalFinancialMonth,
} from './financialMonth';
import RepositoryWithCrypt from './RepositoryWithCrypt';
import { forgetUserDocument, readUserDocument } from './userDocument';

const CONFIRM_TIMEOUT_MS = 10_000;

export class User extends DocumentModel {
  constructor(
    id: string = '',
    public privateHash?: string,
    public fullyMigrated: boolean = false,
    public onboardingDone: boolean = false,
    public financeDay?: number,
    public financeMode?: "start" | "next",
    public financeTimeZone?: string,
  ) {
    super(id);
  }
}

export default class UserRepository extends RepositoryWithCrypt<User> {
  constructor() {
    super(
      "User",
      Collections.Users,
      User,
    );
  }

  private balances?: BalanceCacheRepository;

  public setBalanceCache(balances: BalanceCacheRepository): void {
    this.balances = balances;
  }

  protected override async waitInit(): Promise<void> { }

  /**
   * The financial month saved for the person, which this device adopts. If there is none, the
   * one of this device becomes the one of every device.
   */
  public async getFinancialMonth(): Promise<FinancialMonthConfig> {
    const local = readLocalFinancialMonth();
    const user = await this.getUserData().catch(() => null);
    // Offline or locked: the server may have another one
    if (!user || (user as { encrypted?: unknown }).encrypted) return local;

    const saved = { day: user.financeDay, mode: user.financeMode, timeZone: user.financeTimeZone };
    if (isValidFinancialMonth(saved)) {
      writeLocalFinancialMonth(saved);
      if (ProjectStorage.get(this.clearPendingKey)) await this.clearBalances();
      return saved;
    }
    // Another device may be doing the same: the first one wins
    const accepted = await this.saveFinancialMonth(local, true).catch(() => local);
    writeLocalFinancialMonth(accepted);
    return accepted;
  }

  /**
   * Every saved balance is discarded: the months will have other limits.
   * @throws when the server does not confirm it, and then nothing changes on this device.
   */
  public async setFinancialMonth({ day, mode }: Pick<FinancialMonthConfig, "day" | "mode">): Promise<void> {
    const config = { day, mode, timeZone: deviceTimeZone() };
    if (!isValidFinancialMonth(config)) throw new Error("Invalid financial month");
    if (JSON.stringify(config) === JSON.stringify(readLocalFinancialMonth())) return;

    await this.saveFinancialMonth(config);
    ProjectStorage.set(this.clearPendingKey, "true");
    writeLocalFinancialMonth(config);
    await this.clearBalances();
  }

  private get clearPendingKey() { return `financeMonth.clearPending.${this.userId}`; }

  private async clearBalances(): Promise<void> {
    if (navigator.onLine === false) return;
    try {
      await this.balances?.deleteAll();
      ProjectStorage.remove(this.clearPendingKey);
    } catch (error) {
      console.error("Could not erase the monthly balances", error);
    }
  }

  /** In a transaction: it does not stay in the queue to be applied later when it fails. */
  private async saveFinancialMonth(config: FinancialMonthConfig, onlyIfMissing = false): Promise<FinancialMonthConfig> {
    const id = this.safeUserId;
    const ref = doc(this.ref, id);
    const saving = this.write(() => runTransaction(this.db, async (transaction) => {
      const snap = await transaction.get(ref);
      if (onlyIfMissing && snap.exists()) {
        const user = await this.fromFirestore(id, snap.data());
        const saved = { day: user.financeDay, mode: user.financeMode, timeZone: user.financeTimeZone };
        if (isValidFinancialMonth(saved)) return saved;
      }
      const { day, mode, timeZone } = config;
      const writes = await this.prepareWrites(id, { financeDay: day, financeMode: mode, financeTimeZone: timeZone }, true);
      writes.forEach(({ data, merge }) => transaction.set(ref, data, { merge }));
      return config;
    }));
    const timeout = new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error("The server did not confirm the financial month")), CONFIRM_TIMEOUT_MS);
    });
    return Promise.race([saving, timeout]);
  }

  public override async getAll(): Promise<User[]> {
    return [
      await this.getUserData(),
    ];
  }

  public async updateUserData(data: { [key in keyof User]?: typeof User.prototype[key] }): Promise<void> {
    data.id = this.userId;
    await this.set(data as any, true);
  }

  public async clearOnboardingFlag(): Promise<void> {
    await this.write(() => updateDoc(doc(this.ref, this.safeUserId), {
      onboardingDone: deleteField(),
    }));
  }

  public override set(model: User | DocumentData, merge?: boolean): Promise<DocumentReference<User>> {
    return this.write(() => super.set(model, merge));
  }

  /** The shared read is forgotten again at the end: one made meanwhile may be of before the change. */
  private async write<T>(change: () => Promise<T>): Promise<T> {
    forgetUserDocument();
    try {
      return await change();
    } finally {
      forgetUserDocument();
    }
  }

  public async getUserData(): Promise<User> {
    const user = await readUserDocument(this.safeUserId);
    return await this.fromFirestore(user.id, user.data() as DocumentData);
  }

  public override async deleteAll(): Promise<void> {
    await this.write(() => this.delete(this.safeUserId, false));
  }
}
