/**
 * Store transfer / Internal Supply status labels — single vocabulary for UI + PDF.
 */

import type { StoreTransferStatus } from '../types/storeTransfer.js';

/** Open statuses for fulfill desks / command-center pending (includes PARTIAL*). */
export const OPEN_STORE_TRANSFER_STATUSES: readonly StoreTransferStatus[] = [
  'DRAFT',
  'APPROVED',
  'PARTIALLY_APPROVED',
  'DISPATCHED',
  'PARTIALLY_DISPATCHED',
  'IN_TRANSIT',
  'PARTIALLY_RECEIVED',
] as const;

export const OPEN_STORE_TRANSFER_STATUS_SET = new Set<string>(OPEN_STORE_TRANSFER_STATUSES);

/** Human label for a transfer status (REQUEST/direct/emergency shared). */
export function storeTransferStatusLabel(status: StoreTransferStatus | string): string {
  switch (status) {
    case 'DRAFT':
      return 'Pending approval';
    case 'APPROVED':
      return 'Approved';
    case 'PARTIALLY_APPROVED':
      return 'Partially approved';
    case 'DISPATCHED':
      return 'Dispatched';
    case 'PARTIALLY_DISPATCHED':
      return 'Partially dispatched';
    case 'IN_TRANSIT':
      return 'In transit';
    case 'PARTIALLY_RECEIVED':
      return 'Partially received';
    case 'RECEIVED':
      return 'Completed';
    case 'CANCELLED':
      return 'Cancelled';
    default:
      return String(status || 'Unknown').replace(/_/g, ' ');
  }
}

export function storeTransferWorkflowModeLabel(mode: string | null | undefined): string {
  switch (mode) {
    case 'REQUEST':
      return 'Stock request';
    case 'DIRECT':
      return 'Direct transfer';
    case 'EMERGENCY_OVERRIDE':
      return 'Emergency override';
    default:
      return mode ? String(mode).replace(/_/g, ' ') : '—';
  }
}

/** Compact timeline phase labels for REQUEST mode. */
export const REQUEST_TIMELINE_STEPS = [
  { key: 'DRAFT', label: 'Request' },
  { key: 'APPROVED', label: 'Approved' },
  { key: 'IN_TRANSIT', label: 'Dispatched' },
  { key: 'RECEIVED', label: 'Completed' },
] as const;
