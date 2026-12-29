import { ProjectStorage } from "@utils/ProjectStorage";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/**
 * `_updatedAt` is written with the clock of the device that made the change and reaches
 * the server later when that device was offline. Each sync reads this much before the
 * previous one, so changes up to this late or this skewed are still found.
 */
export const SYNC_OVERLAP_MS = 7 * DAY;

/** Everything is read again after this long, for what the overlap cannot cover. */
export const FULL_SYNC_INTERVAL_MS = 30 * DAY;

/** When the server last confirmed a sync. Local to the device, never sent to Firestore. */
export interface SyncState {
  syncedAt: number;
  fullSyncAt: number;
}

export const syncStateKey = (collectionName: string) => `syncState.${collectionName}`;

/** Null when a full sync is due: first run, invalid data, old state or a clock that went back. */
export function readSyncState(key: string, now: number): SyncState | null {
  try {
    const state = JSON.parse(ProjectStorage.get(key) || "null");
    if (!state || !Number.isFinite(state.syncedAt) || !Number.isFinite(state.fullSyncAt)) return null;
    if (state.syncedAt > now || state.fullSyncAt > now) return null;
    if (now - state.fullSyncAt > FULL_SYNC_INTERVAL_MS) return null;
    return { syncedAt: state.syncedAt, fullSyncAt: state.fullSyncAt };
  } catch {
    return null;
  }
}
