import { getCurrentUser } from "@configs";
import Encryptor, { Hash } from '../crypt/Encryptor';
export type { Hash } from '../crypt/Encryptor';

export { User } from "./UserRepository";
export type { CreditCardWithInfos } from "./CreditcardsRepository";

import UserRepository from "./UserRepository";
import BanksRepository from "./BanksRepository";
import AccountsRepository from './AccountsRepository';
import CategoriesRepository from "./CategoriesRepository";
import AccountsTransactionsRepository from "./AccountTransactionsRepository";
import CreditCardInvoicesRepository from "./CreditCardsInvoicesRepository";
import CreditCardsTransactionsRepository from "./CreditCardsRegistryRepository";
import GroceriesProductsRepository from './GroceriesProductsRepository';
import GroceriesRepository from './GroceriesRepository';
import ResourcesUseRepository from './ResourcesUseRepository';
import CreditcardsRepository from "./CreditcardsRepository";
import RepositoryWithCrypt from "./RepositoryWithCrypt";
import { checkLocalCache, endSession } from "./userDocument";
import CryptoPassRepository from "./CryptoPassRepository";
import AiCallsRepository from "./AiCallsRepository";
import RecurrentTransactionsRepository from "./RecurrentRegistryRepository";
import BalanceCacheRepository from "./BalanceCacheRepository";
import SemanticVectorsRepository from "./SemanticVectorsRepository";
export type { StoredVector } from './SemanticVectorsRepository';
export { default as AiCallsRepository } from './AiCallsRepository';
export { default as CryptoPassRepository } from './CryptoPassRepository';
export { default as RepositoryWithCrypt } from './RepositoryWithCrypt';
export { default as BaseRepository } from './BaseRepository';
export type { WriteState } from './BaseRepository';
export type { DateRange, LoadResult, WalkOptions, WalkVisitor } from './PeriodRepository';
export type { FinancialMonthConfig } from './financialMonth';
export { readLocalFinancialMonth } from './financialMonth';
export { addWriteRejectionListener } from './writeRejections';
export type { WriteRejection } from './writeRejections';

export class Repositories {
  /** Derived data. Private and read by a getter, so that no loop over the collections of data finds it. */
  readonly #balanceCache: BalanceCacheRepository;
  readonly #semanticVectors: SemanticVectorsRepository;

  constructor(
    balanceCache: BalanceCacheRepository,
    semanticVectors: SemanticVectorsRepository,
    public readonly user: UserRepository,
    public readonly banks: BanksRepository,
    public readonly categories: CategoriesRepository,
    public readonly accounts: AccountsRepository,
    public readonly accountTransactions: AccountsTransactionsRepository,
    public readonly recurrentTransactions: RecurrentTransactionsRepository,
    public readonly creditCards: CreditcardsRepository,
    public readonly creditCardsTransactions: CreditCardsTransactionsRepository,
    public readonly creditCardsInvoices: CreditCardInvoicesRepository,
    public readonly products: GroceriesProductsRepository,
    public readonly groceries: GroceriesRepository,
    public readonly resourcesUse: ResourcesUseRepository,
    public readonly aiCalls: AiCallsRepository,
  ) {
    this.#balanceCache = balanceCache;
    this.#semanticVectors = semanticVectors;
  }

  public get balanceCache(): BalanceCacheRepository {
    return this.#balanceCache;
  }

  public get semanticVectors(): SemanticVectorsRepository {
    return this.#semanticVectors;
  }
}

/** The collections of data. */
export type RepoName = Exclude<keyof Repositories, "balanceCache" | "semanticVectors">;
export type InitedRepositories = {
  [K in RepoName]: Promise<Repositories[K]>
}

export type RepositoriesInstance = {
  uid: string;
  instances: Repositories
  encryptor: Encryptor;
}
let repositorieInstances: RepositoriesInstance | null = null;

export const getCurrentRepositoryUserId = (): string | null => {
  if (!repositorieInstances) return null;
  return repositorieInstances.uid;
}

export async function resetRepositories(uid: string, secretHash?: Hash | null): Promise<Repositories> {
  if (repositorieInstances?.uid === uid) return repositorieInstances.instances;

  const cacheChecked = checkLocalCache(uid);
  const encryptor = new Encryptor(CryptoPassRepository.ENCRYPTION_VERSION);
  const balanceCache = new BalanceCacheRepository(uid, encryptor);
  const instances = new Repositories(
    balanceCache,
    new SemanticVectorsRepository(uid),
    new UserRepository(balanceCache),
    new BanksRepository(),
    new CategoriesRepository(),
    new AccountsRepository(balanceCache),
    new AccountsTransactionsRepository(balanceCache),
    new RecurrentTransactionsRepository(),
    new CreditcardsRepository(),
    new CreditCardsTransactionsRepository(balanceCache),
    new CreditCardInvoicesRepository(balanceCache),
    new GroceriesProductsRepository(),
    new GroceriesRepository(),
    new ResourcesUseRepository(),
    new AiCallsRepository(),
  )
  repositorieInstances?.instances.balanceCache.stop();
  repositorieInstances?.instances.semanticVectors.close();
  repositorieInstances = { uid, instances, encryptor };

  // Documents older than the password use a key made from the uid (version `true`).
  // It is always loaded, so an interrupted migration can still read them.
  await encryptor.initWithPass(uid, true);
  if(secretHash)
    await encryptor.initWithHash(secretHash);

  await cacheChecked;
  resetWaiter.done();

  const toWait = Object.entries(instances).map(([, repo]) => {
    if (repo instanceof RepositoryWithCrypt) repo.config(encryptor);
    const init = Date.now();
    return repo.reset(uid);
  });
  
  await Promise.all(toWait);
  balanceCache.start();

  return instances;
}

export function getEncryptor(): Encryptor {
  if (!repositorieInstances) throw new Error('getEncryptor not initialized. Call resetRepositories() first.');
  return repositorieInstances?.encryptor;
}

export function clearRepositories(): void {
  resetWaiter.reset();
  endSession();
  repositorieInstances?.instances.balanceCache.stop();
  repositorieInstances?.instances.semanticVectors.close();
  Object.values(repositorieInstances?.instances ?? {}).forEach((repo: Repositories[RepoName]) => repo.close());
  repositorieInstances = null;
}

export default function getRepositories(): Repositories {
  if (!repositorieInstances) throw new Error('getRepositories not initialized. Call resetRepositories() first.');
  return repositorieInstances.instances;
}

export function getRepositoriesWhenReady(): InitedRepositories {
  return new Proxy(getRepositories(), {
    get(target: Repositories, prop: RepoName): Promise<Repositories[RepoName]> {
      return (async () => {
        if(!target[prop].isReady) {
          await target[prop].waitUntilReady();
        }
        return target[prop];
      })();
    }
  }) as unknown as InitedRepositories;
}

export async function waitUntilReady(...names: RepoName[]): Promise<void> {
  await resetWaiter.wait();
  const repos = getRepositories();
  const toWait = names.filter(name => !repos[name].isReady)
  if (toWait.length === 0) return;

  await Promise.all(toWait.map(name => repos[name].waitUntilReady()));
}

/** As waitUntilReady(), with what is on this device while the server is read. */
export async function waitUntilLocal(...names: RepoName[]): Promise<void> {
  await resetWaiter.wait();
  const repos = getRepositories();
  await Promise.all(names.map(name => repos[name].waitUntilLocal()));
}

export function isAllReady(...names: RepoName[]): boolean {
  if (!repositorieInstances) return false;
  const repos = getRepositories();
  return names
    .every(name => !names.includes(name) || repos[name].isReady);
}

const user = getCurrentUser()
if (user) {
  const sessionHash = CryptoPassRepository.getSyncHash(user.uid);
  if (sessionHash) resetRepositories(user.uid, sessionHash);
}

class PromiseWaiter {
  private promise: Promise<void>;
  private finish: () => void = () => {};

  constructor() {
    this.promise = this.reset();
  }

  reset() {
    this.done();
    this.promise = new Promise<void>((resolve) => {
      this.finish = resolve;
    });
    return this.promise;
  }

  async wait() {
    return await this.promise;
  }
  
  done() {
    console.log("PromiseWaiter done");
    this.finish();
  }
}

const resetWaiter = new PromiseWaiter();
