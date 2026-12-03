import { describe, expect, it } from 'vitest';
import {
  canRejectRequisition,
  canRequesterEditRequisition,
  mapTransferStatusToRequisitionView,
  toRequisitionLineQtyView,
  REQUISITION_FULFILLMENT_ENGINE,
  REQUISITION_WORKFLOW_MODE,
} from './requisitionTransferBridgeSsot.js';

describe('requisitionTransferBridgeSsot', () => {
  it('maps transfer statuses without inventing a second document', () => {
    expect(mapTransferStatusToRequisitionView('DRAFT')).toBe('DRAFT_PENDING_APPROVAL');
    expect(mapTransferStatusToRequisitionView('APPROVED')).toBe('APPROVED');
    expect(mapTransferStatusToRequisitionView('DISPATCHED')).toBe('IN_FULFILLMENT');
    expect(mapTransferStatusToRequisitionView('RECEIVED')).toBe('FULFILLED');
    expect(mapTransferStatusToRequisitionView('CANCELLED')).toBe('REJECTED_OR_CANCELLED');
  });

  it('edit/reject only while DRAFT (pre-dispatch)', () => {
    expect(canRequesterEditRequisition('DRAFT')).toBe(true);
    expect(canRequesterEditRequisition('APPROVED')).toBe(false);
    expect(canRejectRequisition('DRAFT')).toBe(true);
    expect(canRejectRequisition('DISPATCHED')).toBe(false);
  });

  it('preserves requested vs approved vs available (never overwrite requested)', () => {
    const view = toRequisitionLineQtyView({
      quantity: 10,
      quantityApproved: 8,
      availableAtSource: 8,
    });
    expect(view).toEqual({
      requestedQty: 10,
      approvedQty: 8,
      availableAtSource: 8,
    });
  });

  it('fulfillment SSOT is store_transfers / REQUEST mode', () => {
    expect(REQUISITION_FULFILLMENT_ENGINE).toBe('store_transfers');
    expect(REQUISITION_WORKFLOW_MODE).toBe('REQUEST');
  });
});
