import { describe, expect, it } from 'vitest';
import type { StoreTransferAuditEvent } from '../../../shared/types/storeTransfer';
import {
  labelStoreTransferAuditEvent,
  presentStoreTransferAudit,
} from '../../../shared/utils/storeTransferAuditSsot';

function ev(
  partial: Partial<StoreTransferAuditEvent> & Pick<StoreTransferAuditEvent, 'id' | 'eventType'>,
): StoreTransferAuditEvent {
  return {
    storeTransferId: 'st-1',
    workflowMode: 'REQUEST',
    payload: {},
    createdAt: '2026-12-01T15:49:01.000Z',
    userName: 'Ada Admin',
    userRole: 'ADMIN',
    ...partial,
  };
}

describe('storeTransferAuditSsot', () => {
  it('labels CREATED as Requested', () => {
    expect(labelStoreTransferAuditEvent('CREATED')).toBe('Requested');
    expect(labelStoreTransferAuditEvent('APPROVED')).toBe('Approved');
  });

  it('keeps actors and collapses override cascade at the same second', () => {
    const presented = presentStoreTransferAudit([
      ev({
        id: '1',
        eventType: 'CREATED',
        createdAt: '2026-12-01T15:26:54.000Z',
        userName: 'Requester One',
      }),
      ev({
        id: '2',
        eventType: 'APPROVED',
        createdAt: '2026-12-01T15:49:00.000Z',
        userName: 'Approver Two',
      }),
      ev({ id: '3', eventType: 'DISPATCHED', userName: 'Override User' }),
      ev({ id: '4', eventType: 'COMPLETED', userName: 'Override User' }),
      ev({ id: '5', eventType: 'RECEIVED', userName: 'Override User' }),
      ev({
        id: '6',
        eventType: 'OVERRIDE_EXECUTED',
        userName: 'Override User',
        payload: { overrideReason: 'Urgent floor stockout' },
      }),
    ]);

    expect(presented.map((r) => r.eventType)).toEqual([
      'CREATED',
      'APPROVED',
      'OVERRIDE_EXECUTED',
    ]);
    expect(presented[0].userName).toBe('Requester One');
    expect(presented[0].label).toBe('Requested');
    expect(presented[1].userName).toBe('Approver Two');
    expect(presented[2].label).toBe('Completed in one step (override)');
    expect(presented[2].detail).toBe('Urgent floor stockout');
  });

  it('does not hide normal staged dispatch/receive when no override', () => {
    const presented = presentStoreTransferAudit([
      ev({ id: '1', eventType: 'CREATED', createdAt: '2026-12-01T10:00:00.000Z' }),
      ev({ id: '2', eventType: 'APPROVED', createdAt: '2026-12-01T10:01:00.000Z' }),
      ev({ id: '3', eventType: 'DISPATCHED', createdAt: '2026-12-01T10:02:00.000Z' }),
      ev({ id: '4', eventType: 'RECEIVED', createdAt: '2026-12-01T10:03:00.000Z' }),
      ev({ id: '5', eventType: 'COMPLETED', createdAt: '2026-12-01T10:03:01.000Z' }),
    ]);
    expect(presented.map((r) => r.eventType)).toEqual([
      'CREATED',
      'APPROVED',
      'DISPATCHED',
      'RECEIVED',
      'COMPLETED',
    ]);
  });
});
