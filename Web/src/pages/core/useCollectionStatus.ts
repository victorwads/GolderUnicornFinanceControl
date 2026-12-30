import { useEffect, useState } from "react";

import { INTERNAL_CATEGORY_IDS } from "@models";
import getRepositories, { waitUntilLocal } from "@repositories";
import type { CollectionStatus } from "@components/CollectionStatus";
import { retryWhileMissing } from "./retryWhileMissing";

type CollectionName = "accounts" | "creditCards" | "categories";
/** An empty list confirmed by the server brings no notice of change. Looking for it here reads nothing from the server. */
const CHECK_DELAYS_MS = [1_000, 1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 64_000];

async function isKnown(name: CollectionName): Promise<boolean> {
  const repository = getRepositories()[name];
  if (repository.hasSyncedOnce || await repository.isLive()) return true;
  // From before this device kept when it synced. What was created here and not sent yet proves nothing,
  // and the app adds its own categories even without any data
  const stored = repository.getCache(true).filter(({ id }) => !INTERNAL_CATEGORY_IDS.includes(id));
  return stored.length > 0 && stored.length > await repository.countPendingWrites();
}

/** Tells an empty list from one that is not on this device yet. */
export function useCollectionStatus(name: CollectionName): CollectionStatus {
  const [status, setStatus] = useState<CollectionStatus>("loading");

  useEffect(() => {
    let active = true;
    let stop: (() => void) | undefined;

    const check = async () => {
      let known = false;
      try {
        await waitUntilLocal(name);
        if (!active) return;
        // While it listens, the repository also learns that the server confirmed the list
        stop ??= getRepositories()[name].addUpdatedEventListenner(check);
        known = await isKnown(name);
      } catch (error) {
        // The account may have been left meanwhile
        console.error(`Could not read ${name}`, error);
      }
      if (!active) return;
      setStatus(known ? "known" : "missing");
      retry.setMissing(!known);
      if (known) stop?.();
    };
    const retry = retryWhileMissing(check, CHECK_DELAYS_MS);

    check();
    return () => {
      active = false;
      retry.stop();
      stop?.();
    };
  }, [name]);

  return status;
}
