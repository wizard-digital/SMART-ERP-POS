/**
 * Per-document in-process mutex so Process / draft-PO / draft-GR / match
 * cannot overlap on the same staging row (duplicate PO/GR, lost updates).
 * Multi-instance still relies on linkedBusiness idempotency checks after the lock.
 */
const tails = new Map<string, Promise<unknown>>();

export async function withDocumentLock<T>(documentId: string, fn: () => Promise<T>): Promise<T> {
  const key = documentId.trim();
  const prev = tails.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => gate, () => gate);
  tails.set(key, chained);
  await prev.catch(() => undefined);
  try {
    return await fn();
  } finally {
    release();
    if (tails.get(key) === chained) tails.delete(key);
  }
}
