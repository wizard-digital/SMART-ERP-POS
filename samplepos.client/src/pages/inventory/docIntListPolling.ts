/** Statuses whose uploads are still being read; the document list refreshes until none remain. */
const PROCESSING = new Set(['UPLOADED', 'QUEUED', 'PROCESSING']);

export const DOCINT_LIST_POLL_MS = 4000;

export function docIntListRowProcessing(status: string | null | undefined): boolean {
  return !!status && PROCESSING.has(status);
}
