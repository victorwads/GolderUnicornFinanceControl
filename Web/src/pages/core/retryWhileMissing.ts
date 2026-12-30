/** Growing waits, so that a refused read or data that never arrives is not asked for ever. */
export const RETRY_DELAYS_MS = [5_000, 10_000, 20_000, 40_000, 80_000];
/** A connection that comes and goes does not make it ask more often than this. */
const MIN_INTERVAL_MS = 5_000;

const canRun = () => navigator.onLine !== false && document.visibilityState !== "hidden";

export interface Retry {
  /** After each read. While something is missing, `run` is called again, up to the number of delays. */
  setMissing(isMissing: boolean): void;
  stop(): void;
}

/**
 * Asks again for what a screen could not read: when the internet is back and then a few times more.
 * Only while the screen is open and visible. After the last one, only a new connection starts again.
 */
export function retryWhileMissing(run: () => void, delays: readonly number[] = RETRY_DELAYS_MS): Retry {
  let isStopped = false;
  let isMissing = false;
  let count = 0;
  let lastRunAt = -Infinity;
  let isBackOnline = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const start = () => {
    isBackOnline = false;
    lastRunAt = performance.now();
    run();
  };
  const schedule = () => {
    clearTimeout(timer);
    if (!isMissing || !canRun()) return;
    if (isBackOnline) {
      const wait = lastRunAt + MIN_INTERVAL_MS - performance.now();
      if (wait > 0) timer = setTimeout(start, wait);
      else start();
    } else if (count < delays.length) {
      timer = setTimeout(() => {
        count++;
        start();
      }, delays[count]);
    }
  };
  const onOnline = () => {
    count = 0;
    isBackOnline = isMissing;
    schedule();
  };

  window.addEventListener("online", onOnline);
  document.addEventListener("visibilitychange", schedule);
  return {
    setMissing(next) {
      // A read may end after the screen was left
      if (isStopped) return;
      isMissing = next;
      if (!next) {
        count = 0;
        isBackOnline = false;
      }
      schedule();
    },
    stop() {
      isStopped = true;
      clearTimeout(timer);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", schedule);
    },
  };
}
