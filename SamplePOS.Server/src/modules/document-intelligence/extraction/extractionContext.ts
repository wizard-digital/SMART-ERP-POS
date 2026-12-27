import { AsyncLocalStorage } from 'async_hooks';

export class ExtractionCancelledError extends Error {
  constructor() {
    super('Document extraction stopped because the document was cancelled.');
    this.name = 'ExtractionCancelledError';
  }
}

const context = new AsyncLocalStorage<{ isCancelled: () => Promise<boolean> }>();

export function withExtractionContext<T>(isCancelled: () => Promise<boolean>, fn: () => Promise<T>): Promise<T> {
  return context.run({ isCancelled }, fn);
}

export function hasExtractionContext(): boolean {
  return context.getStore() !== undefined;
}

/** Stop spending OCR time on a document the operator cancelled. */
export async function checkExtractionCancelled(): Promise<void> {
  const current = context.getStore();
  if (current && (await current.isCancelled())) throw new ExtractionCancelledError();
}
