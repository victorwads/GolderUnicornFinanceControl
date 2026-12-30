/** A write that seemed saved, because the server took too long or was unreachable, and was refused later. */
export interface WriteRejection {
  /** Name of the kind of record, as in BaseRepository.entityName. */
  entityName: string;
  ids: string[];
  error: Error;
}

const listeners = new Set<(rejection: WriteRejection) => void>();

/**
 * For a warning that works on any screen. When it is called, getCache() already has the
 * previous version back. Writes sent after the page was reloaded are not reported: Firestore
 * does not tell their result.
 */
export function addWriteRejectionListener(listener: (rejection: WriteRejection) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function notifyWriteRejection(rejection: WriteRejection): void {
  listeners.forEach((listener) => listener(rejection));
}
