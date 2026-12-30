import { INTERNAL_CATEGORY_IDS, type CreditCardRegistry, type DocumentModel, type TransferTransaction } from "@models";
import type { LoadResult, Repositories, RepoName, WriteState } from "@repositories";

import { UNDOABLE_KINDS, type DeletionKind, type DeletionOption, type DeletionPlan, type DeletionScope, type LinkCount } from "@features/record-deletion/models/deletion";
import { fingerprint, isTransferSide, pickTransferLegs, RECORD_LINKS } from "@features/record-deletion/services/recordRules";

const DELETION_REPOSITORY = {
  accountEntry: "accountTransactions",
  cardEntry: "creditCardsTransactions",
  transfer: "accountTransactions",
  recurrence: "recurrentTransactions",
  account: "accounts",
  creditCard: "creditCards",
  category: "categories",
} as const satisfies Record<DeletionKind, RepoName>;

/** What this service needs from any repository. */
interface Source {
  waitUntilReady(): Promise<void>;
  getCache(): DocumentModel[];
  getLocalById(id: string): DocumentModel | undefined;
  /** Only in the collections that are not kept whole in memory. */
  loadById?(id: string): Promise<DocumentModel | undefined>;
  walk?(options: object, visit: (items: DocumentModel[]) => void | false): Promise<LoadResult>;
}

const sourceOf = (repositories: Repositories, name: RepoName) => repositories[name] as unknown as Source;

const isUnreadable = (record: DocumentModel) => !!(record as { encrypted?: unknown }).encrypted;

/**
 * Visits every record of a collection, downloading what is missing when there is a connection.
 * False when some may not have been seen.
 */
async function readAll(source: Source, visit: (items: DocumentModel[]) => void | false): Promise<boolean> {
  if (source.walk) {
    try {
      return (await source.walk({}, visit)).complete;
    } catch (error) {
      console.warn("Could not read the whole history", error);
      return false;
    }
  }
  await source.waitUntilReady();
  visit(source.getCache());
  return true;
}

type Undo = () => Promise<WriteState>;

export class DeletionService {
  constructor(private readonly repositories: Repositories) {}

  /** Reads what is stored now and says whether, and how, the record can be deleted. Writes nothing. */
  async plan(kind: DeletionKind, id: string): Promise<DeletionPlan> {
    const { repositories } = this;
    const name: RepoName = DELETION_REPOSITORY[kind];
    const source = sourceOf(repositories, name);
    // loadById() reads one entry; waiting for its collection would read the whole history into memory
    if (!source.loadById) await source.waitUntilReady();
    const record = source.loadById ? await source.loadById(id) : source.getLocalById(id);

    if (!record || record._deletedAt) return { status: "blocked", reason: "missing" };
    if (isUnreadable(record)) return { status: "blocked", reason: "unreadable" };

    switch (kind) {
      case "accountEntry":
        return isTransferSide(record) ? { status: "blocked", reason: "transferSide" } : ready([record]);
      case "transfer":
        return planTransfer(repositories, record as TransferTransaction);
      case "cardEntry":
        return planCardEntry(repositories, record as CreditCardRegistry);
      case "recurrence":
        return ready([record]);
      case "category":
        if (INTERNAL_CATEGORY_IDS.includes(id)) return { status: "blocked", reason: "internalCategory" };
        return planUnlinked(repositories, name, record);
      default:
        return planUnlinked(repositories, name, record);
    }
  }

  /** Deletes what was confirmed. When it changed meanwhile, writes nothing and gives the new plan. */
  async delete(kind: DeletionKind, id: string, shown: DeletionPlan & { status: "ready" }, scope: DeletionScope) {
    // Another tab or device may have changed it while the question was open
    const fresh = await this.plan(kind, id);
    const option = fresh.status === "ready" && fresh.fingerprint === shown.fingerprint
      ? fresh.options.find((candidate) => candidate.scope === scope)
      : undefined;
    if (!option) return { changed: fresh };

    const repository = this.repositories[DELETION_REPOSITORY[kind]];
    const state: WriteState = await repository.deleteMany(option.ids);
    const undo: Undo | undefined = UNDOABLE_KINDS.includes(kind) ? () => repository.restore(option.ids) : undefined;
    return { state, undo };
  }

  /** For what cannot be deleted because it is in use. Gives back how to undo it. */
  async archive(kind: DeletionKind, id: string): Promise<Undo> {
    const repository = this.repositories[DELETION_REPOSITORY[kind] as "accounts" | "creditCards"];
    await repository.set({ id, archived: true }, true);
    return async () => {
      await repository.set({ id, archived: false }, true);
      return "synced";
    };
  }
}

function ready(records: DocumentModel[]): DeletionPlan {
  return {
    status: "ready",
    options: [{ scope: "one", ids: records.map(({ id }) => id) }],
    fingerprint: records.map(fingerprint).sort().join(),
  };
}

/** Both sides or nothing. */
async function planTransfer(repositories: Repositories, record: TransferTransaction): Promise<DeletionPlan> {
  if (!record.transfer?.transferId) return { status: "blocked", reason: "incompleteTransfer" };
  const legs = await repositories.accountTransactions.loadTransferLegs(record);
  const pair = pickTransferLegs(legs.filter((leg) => !leg._deletedAt));
  if (!pair) return { status: "blocked", reason: legs.length < 2 && navigator.onLine === false ? "notOnDevice" : "incompleteTransfer" };
  if (legs.some(isUnreadable)) return { status: "blocked", reason: "unreadable" };
  return ready([pair.source, pair.target]);
}

async function planCardEntry(repositories: Repositories, record: CreditCardRegistry): Promise<DeletionPlan> {
  const { installment } = record;
  if (!installment) return ready([record]);

  const found = new Map<string, DocumentModel>([[record.id, record]]);
  const isComplete = await readAll(sourceOf(repositories, "creditCardsTransactions"), (items) => {
    for (const item of items as CreditCardRegistry[]) {
      if (item.installment?.groupId === installment.groupId && !item._deletedAt) found.set(item.id, item);
    }
    // Nothing else to look for
    return found.size < installment.total ? undefined : false;
  });
  const isKnown = isComplete || found.size >= installment.total;
  const records = [...found.values()];
  const options: DeletionOption[] = [{ scope: "one", ids: [record.id] }];
  if (isKnown && records.length > 1) options.push({ scope: "purchase", ids: records.map(({ id }) => id).sort() });

  return {
    status: "ready",
    options,
    fingerprint: records.map(fingerprint).sort().join(),
    installment: { number: installment.number, total: installment.total },
    purchaseUnknown: !isKnown,
  };
}

/** Accounts, cards and categories are only deleted when nothing refers to them. */
async function planUnlinked(repositories: Repositories, name: RepoName, record: DocumentModel): Promise<DeletionPlan> {
  let isComplete = true;
  const links: LinkCount[] = [];
  for (const { entity, pointsTo } of RECORD_LINKS[name] ?? []) {
    let count = 0;
    const seen = await readAll(sourceOf(repositories, entity), (items) => {
      for (const item of items) {
        // What an unreadable record refers to cannot be told
        if (isUnreadable(item)) isComplete = false;
        else if (!item._deletedAt && pointsTo(item, record.id)) count++;
      }
    });
    isComplete &&= seen;
    if (count > 0) links.push({ entity, count });
  }

  const subcategories = links.filter(({ entity }) => entity === "categories");
  if (subcategories.length) return { status: "blocked", reason: "subcategories", links: subcategories };
  if (links.length) return { status: "blocked", reason: "linked", links };
  if (!isComplete) return { status: "blocked", reason: "incompleteHistory" };
  return ready([record]);
}
