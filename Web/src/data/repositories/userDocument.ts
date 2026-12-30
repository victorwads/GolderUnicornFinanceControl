import { collection, doc, type DocumentData, type DocumentSnapshot, getDoc, getDocFromCache, getFirestore } from "firebase/firestore";

import { ProjectStorage } from "@utils/ProjectStorage";
import { Collections } from "../firebase/Collections";

/** Enough for everything that asks for it when the app starts. */
const SHARE_MS = 10_000;

type Reading = { uid: string; snapshot: Promise<DocumentSnapshot<DocumentData>>; endedAt?: number };
let shared: Reading | null = null;

const userDocument = (uid: string) => doc(collection(getFirestore(), Collections.Users), uid);
const checks = new Map<string, Promise<void>>();

/**
 * The browser erases the cache of Firestore as a whole, never a part of it. The document of the person
 * is there since the first access: without it, what this device noted as read is no longer here.
 * Once per session, and asked before the server is, which would put the document back.
 */
export function checkLocalCache(uid: string): Promise<void> {
  let check = checks.get(uid);
  if (!check) {
    check = getDocFromCache(userDocument(uid))
      .then((snapshot) => snapshot.exists(), () => false)
      .then((isHere) => { if (!isHere) ProjectStorage.removeStartingWith("syncState.", "coverage."); });
    checks.set(uid, check);
  }
  return check;
}

/** The next use of an account is a new session: it checks the cache again and reads the document again. */
export function endSession(): void {
  checks.clear();
  shared = null;
}

/**
 * The document of the person. The start of the app needs it for the password, the financial month and the
 * first screen: they share one read. It is still encrypted: each one decrypts it with the key it has.
 */
export function readUserDocument(uid: string): Promise<DocumentSnapshot<DocumentData>> {
  const isShared = shared?.uid === uid && (shared.endedAt === undefined || Date.now() - shared.endedAt < SHARE_MS);
  if (isShared) return shared!.snapshot;

  // Asked in this order, the cache answers as it was before the server sent the document
  const checked = checkLocalCache(uid);
  const read = getDoc(userDocument(uid));
  const reading: Reading = { uid, snapshot: checked.then(() => read) };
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
