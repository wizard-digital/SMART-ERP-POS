/**
 * Requisition ↔ Multistore transfer bridge (Phase D) — SSOT.
 *
 * Integrity rules:
 * - Requisition documents ARE store_transfers with workflowMode=REQUEST.
 * - Approve / reject must not post stock movements (dispatch/receive do).
 * - Dispatch records TRANSFER_OUT; receive records TRANSFER_IN on stock_movements
 *   (reference_type=STORE_TRANSFER) so Movement History is SSOT with Internal Supply.
 * - No parallel inventory engine; Available/Requested/Approved map to transfer lines.
 */

import type { StoreTransferStatus } from '../types/storeTransfer.js';
import type { TransferWorkflowCapabilities } from '../types/transferWorkflow.js';

export const REQUISITION_FULFILLMENT_ENGINE = 'store_transfers' as const;

export const REQUISITION_WORKFLOW_MODE = 'REQUEST' as const;

/** Destination stores for requisition fulfillment (existing transfer rule). */
export const REQUISITION_DESTINATION_STORE_TYPE = 'SELLING' as const;

export type RequisitionViewStatus =
  | 'DRAFT_PENDING_APPROVAL'
  | 'APPROVED'
  | 'PARTIALLY_APPROVED'
  | 'IN_FULFILLMENT'
  | 'FULFILLED'
  | 'REJECTED_OR_CANCELLED'
  | 'UNKNOWN';

export function mapTransferStatusToRequisitionView(
  status: StoreTransferStatus | string,
): RequisitionViewStatus {
  switch (status) {
    case 'DRAFT':
      return 'DRAFT_PENDING_APPROVAL';
    case 'APPROVED':
      return 'APPROVED';
    case 'PARTIALLY_APPROVED':
      return 'PARTIALLY_APPROVED';
    case 'DISPATCHED':
    case 'PARTIALLY_DISPATCHED':
    case 'IN_TRANSIT':
    case 'PARTIALLY_RECEIVED':
      return 'IN_FULFILLMENT';
    case 'RECEIVED':
      return 'FULFILLED';
    case 'CANCELLED':
      return 'REJECTED_OR_CANCELLED';
    default:
      return 'UNKNOWN';
  }
}

export function requisitionViewStatusLabel(status: RequisitionViewStatus): string {
  switch (status) {
    case 'DRAFT_PENDING_APPROVAL':
      return 'Pending approval';
    case 'APPROVED':
      return 'Approved';
    case 'PARTIALLY_APPROVED':
      return 'Partially approved';
    case 'IN_FULFILLMENT':
      return 'In fulfillment';
    case 'FULFILLED':
      return 'Fulfilled';
    case 'REJECTED_OR_CANCELLED':
      return 'Rejected / cancelled';
    default:
      return 'Unknown';
  }
}

/** Requester may edit lines only while the underlying transfer is DRAFT. */
export function canRequesterEditRequisition(status: StoreTransferStatus | string): boolean {
  return status === 'DRAFT';
}

/** Reject/cancel only while DRAFT (before any dispatch). */
export function canRejectRequisition(status: StoreTransferStatus | string): boolean {
  return status === 'DRAFT';
}

export interface RequisitionLineQtyView {
  requestedQty: number;
  approvedQty: number | null;
  availableAtSource: number | null;
}

export function toRequisitionLineQtyView(line: {
  quantity: number;
  quantityApproved?: number | null;
  availableAtSource?: number | null;
}): RequisitionLineQtyView {
  return {
    requestedQty: line.quantity,
    approvedQty: line.quantityApproved ?? null,
    availableAtSource: line.availableAtSource ?? null,
  };
}

export function getRequisitionHubLabels(
  capabilities: TransferWorkflowCapabilities | null | undefined,
) {
  const canApprove = Boolean(capabilities?.canApprove);
  return {
    pageTitle: 'Requisitions',
    pageDescription:
      'Request stock from Main for your store. Approvers set approved qty (may be less than requested). Fulfillment uses Multistore transfers — stock moves only on dispatch/receive.',
    createLabel: 'New requisition',
    submitLabel: 'Submit for approval',
    listNumberHeader: 'Requisition #',
    workflowHint: canApprove
      ? 'Request → approve (qty) → dispatch → receive. Approve does not deduct stock.'
      : 'Submit a requisition; warehouse reviews Available at Main and approved qty before dispatch.',
    detailDrawerTitle: 'Requisition',
    destinationHint: 'Destination must be an active shop / department store (SELLING type).',
  };
}

/**
 * Evidence anchor: approve stage must not invoke stock movement APIs.
 * Call sites / proofs grep these forbidden tokens in approveTransfer only.
 */
export const REQUISITION_APPROVE_FORBIDDEN_STOCK_TOKENS = [
  'recordMovement',
  'deductStock',
  'transferLot',
  'GOODS_ISSUE',
  'TRANSFER_OUT',
  'TRANSFER_IN',
] as const;
