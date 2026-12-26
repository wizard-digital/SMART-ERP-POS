import { HandledApiError, parseApiError } from '../../utils/errorHandler';

/** HTTP status of a failed Document Intelligence action, when the server answered. */
export function docIntErrorStatus(err: unknown): number | undefined {
  return err instanceof HandledApiError ? err.httpStatus : parseApiError(err).status;
}

/**
 * The server refused because the document is no longer what the screen shows (a gate 409, or
 * gone 404): the reason dialog's premise is stale, so it closes. Validation and network failures
 * keep it open with the typed reason.
 */
export function docIntDialogStaleAfter(err: unknown): boolean {
  const status = docIntErrorStatus(err);
  return status === 409 || status === 404;
}
