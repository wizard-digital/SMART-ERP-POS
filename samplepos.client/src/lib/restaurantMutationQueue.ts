/**
 * Per-key FIFO async mutation queue for Restaurant FOH.
 *
 * Prevents rapid taps (-1, +1, menu add, void) on the same table/ticket from
 * overlapping with stale React state or racing on server itemIds.
 * Each queued task runs strictly after the prior task on the same key settles
 * (whether resolved or rejected), while different keys run concurrently.
 */
export interface KeyedMutationQueue {
  enqueue<T>(key: string, task: () => Promise<T>): Promise<T>;
  isBusy(key: string): boolean;
  pendingCount(key: string): number;
}

export function createKeyedMutationQueue(): KeyedMutationQueue {
  const tails = new Map<string, Promise<unknown>>();
  const counts = new Map<string, number>();

  return {
    enqueue<T>(key: string, task: () => Promise<T>): Promise<T> {
      const prev = tails.get(key) ?? Promise.resolve();
      counts.set(key, (counts.get(key) ?? 0) + 1);

      const next = prev.then(
        () => task(),
        () => task(),
      );

      const cleanup = next.then(
        () => {
          const left = (counts.get(key) ?? 1) - 1;
          if (left <= 0) {
            counts.delete(key);
            if (tails.get(key) === cleanup) tails.delete(key);
          } else {
            counts.set(key, left);
          }
        },
        () => {
          const left = (counts.get(key) ?? 1) - 1;
          if (left <= 0) {
            counts.delete(key);
            if (tails.get(key) === cleanup) tails.delete(key);
          } else {
            counts.set(key, left);
          }
        },
      );

      tails.set(key, cleanup);
      return next;
    },

    isBusy(key: string): boolean {
      return (counts.get(key) ?? 0) > 0;
    },

    pendingCount(key: string): number {
      return counts.get(key) ?? 0;
    },
  };
}
