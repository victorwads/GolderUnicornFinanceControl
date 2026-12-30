import BaseRepository from "./BaseRepository";

import { AiCallContext } from "@models";
import { Collections } from "../firebase/Collections";
import {
  arrayUnion, getDocs, limit, orderBy, query, startAfter, where,
  type DocumentData, type Query, type QueryDocumentSnapshot,
  Timestamp,
} from "firebase/firestore";
import { addResourceUse } from "./ResourcesUseRepositoryShared";

export const AI_CALLS_PAGE_SIZE = 20;
/** After this, loadSince() asks what changed, as other devices may have used the assistant. */
const STALE_AFTER_MS = 5 * 60 * 1000;
/** Margin for the clocks of other devices. */
const CLOCK_OVERLAP_MS = 5 * 60 * 1000;

export type AiCallsCursor = QueryDocumentSnapshot<DocumentData>;

export interface AiCallsHistory {
  /** Newest first is up to the caller. */
  items: AiCallContext[];
  hasMore: boolean;
}

interface LoadedHistory {
  /** Where the following page starts; null when the last one was read. */
  next: AiCallsCursor | null;
  /** Everything changed since this moment was read. */
  oldest: number;
  /** False when only the device could be asked. */
  confirmed: boolean;
}

/**
 * The conversations only grow and each one read is paid, so they are never loaded whole: the
 * history reads pages, the spending limit reads the current month and the listener follows what
 * changes while the app is open. Only the export and the removal of the data read everything.
 */
export default class AiCallsRepository extends BaseRepository<AiCallContext> {
  private loaded: { from: number; syncedAt: number } | null = null;
  private loading: Promise<unknown> = Promise.resolve();
  private openedAt = Date.now();
  private history: LoadedHistory | null = null;

  constructor() {
    super(
      "AI Call",
      `${Collections.Users}/{userId}/${Collections.AiCalls}`,
      AiCallContext,
    );
  }

  public override async reset(userId?: string) {
    await super.reset(userId);
    this.loaded = null;
    this.history = null;
    this.openedAt = Date.now();
  }

  /** Nothing is loaded ahead. */
  protected override async waitInit(): Promise<void> {
    this.waitFinished = true;
  }

  protected override createListenerQuery() {
    return this.createUpdatedSinceQuery(Timestamp.fromMillis(this.openedAt - CLOCK_OVERLAP_MS));
  }

  /**
   * The conversations of the history screen, one page from the server and then one more for each
   * call with `more`. The pages already read are kept: opening the screen again reads nothing.
   */
  public async loadHistory({ more = false } = {}): Promise<AiCallsHistory> {
    const history = this.history;
    if (more ? history?.next : !history?.confirmed) {
      const after = more ? history!.next : null;
      // One more than the page tells whether there is another
      const conditions = [
        orderBy("_updatedAt", "desc"), ...(after ? [startAfter(after)] : []), limit(AI_CALLS_PAGE_SIZE + 1),
      ];
      const { docs, items, fromCache } = await this.read(query(this.ref, ...conditions), AI_CALLS_PAGE_SIZE);
      this.history = {
        next: docs.length > AI_CALLS_PAGE_SIZE ? docs[AI_CALLS_PAGE_SIZE - 1] : null,
        oldest: Math.min(history?.oldest ?? Infinity, ...items.map((call) => call._updatedAt.getTime())),
        confirmed: !fromCache,
      };
    }
    return this.getHistory();
  }

  /** What loadHistory() would answer now, from memory. */
  public getHistory(): AiCallsHistory {
    const hasMore = !!this.history?.next;
    const oldest = hasMore ? this.history!.oldest : -Infinity;
    // Others may be in memory, as an old one that was opened: they would leave a gap in the list
    return { items: this.getCache().filter((call) => call._updatedAt.getTime() >= oldest), hasMore };
  }

  /**
   * The conversations changed since `from`. The server is asked for them once per session, and
   * later only for what changed, so it can be called at every step of the assistant.
   */
  public loadSince(from: Date): Promise<AiCallContext[]> {
    // In turns, so that two callers at the start do not read the same conversations twice
    const result = this.loading.then(async () => {
      const loaded = this.loaded && this.loaded.from <= from.getTime() ? this.loaded : null;
      const startedAt = Date.now();
      if (!loaded || startedAt - loaded.syncedAt > STALE_AFTER_MS) {
        const since = loaded ? new Date(loaded.syncedAt - CLOCK_OVERLAP_MS) : from;
        const { fromCache } = await this.read(query(this.ref, where("_updatedAt", ">=", since)));
        // Offline, only what is on the device was seen: ask again next time
        if (!fromCache) this.loaded = { from: loaded?.from ?? from.getTime(), syncedAt: startedAt };
      }
      return this.getCache().filter((call) => call._updatedAt >= from);
    });
    this.loading = result.catch(() => undefined);
    return result;
  }

  /** Undefined when it does not exist; null when the server did not answer and the device lacks it. */
  public async loadById(id: string): Promise<AiCallContext | undefined | null> {
    let model = this.getStored(id);
    if (!model) {
      const at = ++this.clock;
      const server = await this.readFromServer(id);
      model = server === null ? (await this.readStored(id))?.model : server;
      if (!model) return server;
      this.applyToCache(model, at);
    }
    return model._deletedAt ? undefined : model;
  }

  public override set(model: AiCallContext | DocumentData, merge = false) {
    // The instance stays in memory: it counts in this month even when it started before
    if (model instanceof AiCallContext) model._updatedAt = new Date();
    return super.set(model, merge);
  }

  public override async deleteAll(): Promise<void> {
    // Only what is known is deleted
    await this.read(this.ref);
    await super.deleteAll();
    this.loaded = null;
    this.history = null;
  }

  public addMessage(callId: string, message: any) {
    return this.set(
      {
        id: callId,
        messages: arrayUnion(message),
      },
      true
    );
  }

  /** Reads from the server, or from the device when offline, keeping in memory what is newer. */
  private async read(source: Query<any, DocumentData>, size = Infinity) {
    const ref = this.ref;
    const at = ++this.clock;
    const snap = await getDocs(source);
    const { fromCache } = snap.metadata;
    addResourceUse({ db: { remote: { queryReads: 1, docReads: fromCache ? 0 : snap.docs.length } } });

    const items: AiCallContext[] = [];
    // The user may have changed meanwhile
    if (ref !== this.ref) return { docs: [], items, fromCache: true };
    for (const model of await this.decode(snap.docs.slice(0, size))) {
      const item = this.applyToCache(model, at) ? model : this.getStored(model.id);
      if (item && !item._deletedAt) items.push(item);
    }
    return { docs: snap.docs as AiCallsCursor[], items, fromCache };
  }
}
