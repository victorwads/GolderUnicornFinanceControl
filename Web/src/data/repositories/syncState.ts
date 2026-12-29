import { ProjectStorage } from "@utils/ProjectStorage";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/**
 * `_updatedAt` is written with the clock of the device that made the change and reaches
 * the server later when that device was offline. So each sync also reads some time before
 * the previous one: a little on every start, for clocks that differ, and a lot once a day,
 * for devices that were offline. A large one on every start would read an import again each time.
 */
export const SHORT_OVERLAP_MS = HOUR;
export const WIDE_OVERLAP_MS = 7 * DAY;
const WIDE_INTERVAL_MS = DAY;

/** Everything is read again after this long, for what the overlap cannot cover. */
export const FULL_SYNC_INTERVAL_MS = 30 * DAY;

/** When the server last confirmed each kind of sync. Local to the device, never sent to Firestore. */
export interface SyncState {
  syncedAt: number;
  fullSyncAt: number;
  /** With the large overlap. A full sync counts as one. */
  wideSyncAt: number;
  /** When this device started, for collections it does not have completely. */
  startedAt?: number;
}

export const syncStateKey = (collectionName: string) => `syncState.${collectionName}`;

/** Null when a full sync is due: first run, invalid data, old state or a clock that went back. */
export function readSyncState(key: string, now: number, fullSyncInterval = FULL_SYNC_INTERVAL_MS): SyncState | null {
  try {
    const { syncedAt, fullSyncAt, wideSyncAt = 0, startedAt } = JSON.parse(ProjectStorage.get(key) || "null") ?? {};
    if (![syncedAt, fullSyncAt, wideSyncAt].every(Number.isFinite)) return null;
    if (Math.max(syncedAt, fullSyncAt, wideSyncAt) > now) return null;
    if (now - fullSyncAt > fullSyncInterval) return null;
    return { syncedAt, fullSyncAt, wideSyncAt, startedAt };
  } catch {
    return null;
  }
}

/** From when to ask for changes. `wide` only when the one with the large overlap is due. */
export function getRecentSince({ syncedAt, wideSyncAt }: SyncState, now: number): { short: Date; wide?: Date } {
  const short = new Date(syncedAt - SHORT_OVERLAP_MS);
  if (now - wideSyncAt <= WIDE_INTERVAL_MS) return { short };
  // The previous one may have been days ago: nothing in between may be left out
  const from = wideSyncAt > 0 ? Math.min(syncedAt, wideSyncAt) : syncedAt;
  return { short, wide: new Date(from - WIDE_OVERLAP_MS) };
}
