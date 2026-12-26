import { describe, expect, it } from 'vitest';
import { AxiosError, AxiosHeaders } from 'axios';
import { HandledApiError } from '../utils/errorHandler';
import { docIntDialogStaleAfter, docIntErrorStatus } from '../pages/inventory/docIntActionErrors';

function axiosHttpError(status: number, error: string) {
  const config = { headers: new AxiosHeaders() };
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, null, {
    status,
    statusText: '',
    headers: {},
    config,
    data: { success: false, error },
  });
}

describe('Document Intelligence: reason dialog after a failed action', () => {
  it('a gate refusal (409) or a vanished document (404) closes the stale dialog', () => {
    const refused = axiosHttpError(409, 'Cancelled — the document is read-only.');
    expect(docIntErrorStatus(refused)).toBe(409);
    expect(docIntDialogStaleAfter(refused)).toBe(true);
    expect(docIntDialogStaleAfter(axiosHttpError(404, 'Document not found'))).toBe(true);
  });

  it('the interceptor-handled form of a 409 closes it too', () => {
    expect(docIntDialogStaleAfter(new HandledApiError('Cancelled — the document is read-only.', { httpStatus: 409 }))).toBe(true);
  });

  it('validation, permission, server and network failures keep the dialog and the typed reason', () => {
    expect(docIntDialogStaleAfter(axiosHttpError(400, 'Reason too short'))).toBe(false);
    expect(docIntDialogStaleAfter(axiosHttpError(403, 'Forbidden'))).toBe(false);
    expect(docIntDialogStaleAfter(axiosHttpError(500, 'boom'))).toBe(false);
    const timeout = new AxiosError('timeout of 30000ms exceeded', 'ECONNABORTED');
    expect(docIntErrorStatus(timeout)).toBeUndefined();
    expect(docIntDialogStaleAfter(timeout)).toBe(false);
    expect(docIntDialogStaleAfter(new Error('Network Error'))).toBe(false);
  });
});
