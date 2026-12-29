import { signOut } from "firebase/auth";
import { clearIndexedDbPersistence, getFirestore, terminate, waitForPendingWrites } from "firebase/firestore";

import { ProjectStorage } from '@utils/ProjectStorage';
import { app, auth } from "@configs";
import { clearSemanticSearch } from "@features/semantic-search/services/semanticSearch";
import getRepositories, { clearRepositories } from "@repositories";
import { clearServices } from "@services";

const SEND_TIMEOUT_MS = 10_000;
const STEP_TIMEOUT_MS = 5_000;

type ClearSessionOptions = {
  /** For deliberate deletions: leaves without trying to send or asking. */
  discardPending?: boolean;
};

let running: Promise<boolean> | null = null;

/**
 * Signs out and erases the local data. Changes not yet sent live only in that data, so
 * it first tries to send them and, if that fails, leaves only with explicit consent.
 * @returns false when the person chose to stay.
 */
export function clearSession(options?: ClearSessionOptions): Promise<boolean> {
  // Also used directly as a click handler, which passes the event
  const discard = options?.discardPending === true;
  running ??= leave(discard).finally(() => { running = null; });
  return running;
}

async function leave(discard: boolean): Promise<boolean> {
  const db = getFirestore(app);
  if (!discard && !await sendPendingWrites()) {
    const count = await countPendingWrites();
    // Nothing of the person is waiting, only usage statistics
    if (count !== 0 && !window.confirm(lossMessage(count))) return false;
  }

  // Each step may fail or block, for example with another tab open: none may prevent leaving
  await step("terminate", () => terminate(db));
  await step("clear local data", () => clearIndexedDbPersistence(db));
  await step("clear repositories", clearRepositories);
  await step("clear services", clearServices);
  await step("clear semantic search", clearSemanticSearch);
  await step("sign out", () => signOut(auth));
  ProjectStorage.clear();
  window.location.reload();
  return true;
}

/** The write queue is shared by all tabs, so this covers the other ones too. */
async function sendPendingWrites(): Promise<boolean> {
  const offline = navigator.onLine === false;
  return within(waitForPendingWrites(getFirestore(app)), offline ? 300 : SEND_TIMEOUT_MS);
}

/** Null when it is not possible to know. */
async function countPendingWrites(): Promise<number | null> {
  try {
    const { resourcesUse, banks, ...userData } = getRepositories();
    const counts = await Promise.all(Object.values(userData).map((repo) => repo.countPendingWrites()));
    return counts.reduce((total, count) => total + count, 0);
  } catch (error) {
    console.error("Could not count the pending changes", error);
    return null;
  }
}

function lossMessage(count: number | null): string {
  const changes = count === null ? "Há alterações que ainda não foram enviadas"
    : count === 1 ? "1 alteração ainda não foi enviada"
    : `${count} alterações ainda não foram enviadas`;
  return `${changes} ao servidor. Se você sair agora, isso será perdido para sempre.\n\n`
    + "Para não perder, cancele, conecte-se à internet e saia depois.\n\nSair mesmo assim?";
}

/** Whether the promise succeeded in time. */
async function within(promise: Promise<unknown>, timeoutMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs); });
  try {
    return await Promise.race([promise.then(() => true, () => false), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function step(name: string, action: () => unknown): Promise<void> {
  const done = await within(Promise.resolve().then(action), STEP_TIMEOUT_MS);
  if (!done) console.error(`Leaving the account: could not ${name}`);
}
