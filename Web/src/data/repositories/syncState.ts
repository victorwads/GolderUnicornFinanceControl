import { Timestamp } from "firebase/firestore";

import { ProjectStorage } from "@utils/ProjectStorage";

/**
 * Up to where this device has the changes of a collection: the newest `_updatedAt` that the
 * server sent when asked for them. Every write has the time of the server, so the next question
 * starts there. What is in the cache would not do: a write made here is newer than one of
 * another device that has not arrived yet.
 */
export const syncStateKey = (collectionName: string) => `syncState.${collectionName}`;

/**
 * The time is given before the write is visible, so the last moments are asked once more. It
 * also ignores dates in the future, from when each device wrote the time of its own clock.
 */
const SETTLE_MS = 5_000;

/** Null when the server never answered. */
export function readCursor(key: string): Timestamp | null {
  try {
    const { seconds, nanoseconds } = JSON.parse(ProjectStorage.get(key) || "null") ?? {};
    return Number.isInteger(seconds) && Number.isInteger(nanoseconds) ? new Timestamp(seconds, nanoseconds) : null;
  } catch {
    return null;
  }
}

export const getCursorLimit = () => Timestamp.fromMillis(Date.now() - SETTLE_MS);

/** Never goes back. Keeps the nanoseconds: rounded down, the last batch would be read on every start. */
export function advanceCursor(key: string, dates: Timestamp[]): void {
  const limit = getCursorLimit();
  const next = dates.filter((date) => date <= limit).reduce((a, b) => (a > b ? a : b), new Timestamp(0, 0));
  const current = readCursor(key);
  if (current && current >= next) return;
  ProjectStorage.set(key, JSON.stringify({ seconds: next.seconds, nanoseconds: next.nanoseconds }));
}
