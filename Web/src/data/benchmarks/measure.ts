export type Result = {
  n: number; group: string; name: string;
  medianMs: number; minMs: number; maxMs: number; runs: number;
  /** Maior intervalo sem a thread principal atender um timer (só navegador). */
  maxBlockMs?: number;
  note?: string;
};

const round = (value: number) => Math.round(value * 100) / 100;

export function createRecorder(onResult: (result: Result) => void, trackBlocking = false) {
  return async function measure<T>(
    n: number, group: string, name: string, runs: number, task: () => T | Promise<T>, note?: string,
  ): Promise<T> {
    const times: number[] = [];
    let maxBlockMs = 0;
    let value!: T;
    for (let i = 0; i < runs; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      let last = performance.now();
      const timer = trackBlocking
        ? setInterval(() => {
          const now = performance.now();
          maxBlockMs = Math.max(maxBlockMs, now - last);
          last = now;
        }, 4)
        : undefined;
      const start = performance.now();
      last = start;
      value = await task();
      const end = performance.now();
      times.push(end - start);
      maxBlockMs = Math.max(maxBlockMs, end - last);
      clearInterval(timer);
    }
    times.sort((a, b) => a - b);
    onResult({
      n, group, name, runs, note,
      medianMs: round(times[Math.floor(times.length / 2)]),
      minMs: round(times[0]),
      maxMs: round(times[times.length - 1]),
      ...(trackBlocking ? { maxBlockMs: round(maxBlockMs) } : {}),
    });
    return value;
  };
}

export type Measure = ReturnType<typeof createRecorder>;
