import { describe, expect, it } from 'vitest';
import { summarizeTransferLineStatus } from '../../../shared/utils/transferNegotiation';

describe('summarizeTransferLineStatus', () => {
  it('returns one Complete badge for fully received lines', () => {
    expect(
      summarizeTransferLineStatus({
        quantity: 8,
        quantityApproved: 8,
        quantityDispatched: 8,
        quantityReceived: 8,
      }),
    ).toEqual({ tone: 'FULL', label: 'Complete' });
  });

  it('does not invent three stage statuses', () => {
    const summary = summarizeTransferLineStatus({
      quantity: 100,
      quantityApproved: 100,
      quantityDispatched: 100,
      quantityReceived: 100,
    });
    expect(summary.label).toBe('Complete');
    expect(summary.label).not.toBe('Full');
  });

  it('shows Approved before dispatch', () => {
    expect(
      summarizeTransferLineStatus({
        quantity: 5,
        quantityApproved: 5,
        quantityDispatched: 0,
        quantityReceived: 0,
      }),
    ).toEqual({ tone: 'FULL', label: 'Approved' });
  });
});
