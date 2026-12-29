import { CryptoPassRepository, getCurrentRepositoryUserId } from "@repositories";
import { ProjectStorage } from "@utils/ProjectStorage";

import Encryptor from "../../../data/crypt/Encryptor";

/**
 * The person's own API key. It stays only in this device, encrypted with the key derived from the
 * encryption password, and leaves with the other local data on logout.
 */
export type StoredKey =
  | { status: "missing" }
  /** Saved with another encryption password, or the session is locked. */
  | { status: "unreadable" }
  | { status: "ready"; key: string };

const storageKey = (uid: string) => `anthropicKey.${uid}`;

/** Built from the password of the session, never from a default, so the key cannot be saved without one. */
async function getSessionEncryptor(uid: string): Promise<Encryptor | null> {
  const hash = CryptoPassRepository.getSyncHash(uid);
  if (!hash) return null;
  const encryptor = new Encryptor(CryptoPassRepository.ENCRYPTION_VERSION);
  await encryptor.initWithHash(hash);
  return encryptor;
}

/** Returns false, saving nothing, when it cannot be encrypted. */
export async function saveAnthropicKey(key: string): Promise<boolean> {
  const uid = getCurrentRepositoryUserId();
  const encryptor = uid ? await getSessionEncryptor(uid) : null;
  if (!uid || !encryptor) return false;

  const { value } = await encryptor.encrypt({ value: key });
  ProjectStorage.set(storageKey(uid), value);
  return true;
}

export async function readAnthropicKey(): Promise<StoredKey> {
  const uid = getCurrentRepositoryUserId();
  const value = uid ? ProjectStorage.get(storageKey(uid)) : null;
  if (!uid || !value) return { status: "missing" };

  const encryptor = await getSessionEncryptor(uid);
  if (!encryptor || !await encryptor.canDecrypt(value)) return { status: "unreadable" };
  const { value: key } = await encryptor.decrypt({ value, encrypted: CryptoPassRepository.ENCRYPTION_VERSION });
  return { status: "ready", key };
}

export function removeAnthropicKey(): void {
  const uid = getCurrentRepositoryUserId();
  if (uid) ProjectStorage.remove(storageKey(uid));
}
