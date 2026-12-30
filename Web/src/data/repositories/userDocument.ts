import { collection, doc, type DocumentData, type DocumentSnapshot, getDoc, getFirestore } from "firebase/firestore";

import { Collections } from "../firebase/Collections";

/** Enough for everything that asks for it when the app starts. */
const SHARE_MS = 10_000;

type Reading = { uid: string; snapshot: Promise<DocumentSnapshot<DocumentData>>; endedAt?: number };
let shared: Reading | null = null;

/**
 * The document of the person. The start of the app needs it for the password, the financial month and the
 * first screen: they share one read. It is still encrypted: each one decrypts it with the key it has.
 */
export function readUserDocument(uid: string): Promise<DocumentSnapshot<DocumentData>> {
  const isShared = shared?.uid === uid && (shared.endedAt === undefined || Date.now() - shared.endedAt < SHARE_MS);
  if (isShared) return shared!.snapshot;

  const reading: Reading = { uid, snapshot: getDoc(doc(collection(getFirestore(), Collections.Users), uid)) };
  shared = reading;
  reading.snapshot.then(
    () => { reading.endedAt = Date.now(); },
    // The next one tries again
    () => { if (shared === reading) shared = null; }
  );
  return reading.snapshot;
}

/** What was read before a change must not be given after it. */
export function forgetUserDocument(): void {
  shared = null;
}
