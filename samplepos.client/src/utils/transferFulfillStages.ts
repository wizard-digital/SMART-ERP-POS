/**
 * Next Internal Supply fulfill step(s) for a transfer status — SSOT for
 * Requests row actions and Fulfill cards (approve → dispatch → receive).
 */
import type { StoreTransfer, StoreTransferStatus } from '../../../shared/types/storeTransfer';
import {
  hasActionableFulfillQty,
} from '../../../shared/utils/transferNegotiation';
import type { TransferNegotiationStage } from '../components/inventory/TransferNegotiationWorkspace';

export function nextFulfillStages(status: StoreTransferStatus): TransferNegotiationStage[] {
  if (status === 'DRAFT') return ['approve'];
  if (status === 'APPROVED' || status === 'PARTIALLY_APPROVED') return ['dispatch'];
  if (status === 'PARTIALLY_DISPATCHED') return ['dispatch', 'receive'];
  if (
    status === 'IN_TRANSIT' ||
    status === 'DISPATCHED' ||
    status === 'PARTIALLY_RECEIVED'
  ) {
    return ['receive'];
  }
  return [];
}

/**
 * Prefer stages that still have line qty to act on (avoids empty Dispatch with 0 remaining).
 * Falls back to status-based stages when lines are not loaded yet.
 */
export function nextActionableFulfillStages(
  transfer: Pick<StoreTransfer, 'status' | 'lines'> | null | undefined,
): TransferNegotiationStage[] {
  if (!transfer) return [];
  const byStatus = nextFulfillStages(transfer.status);
  if (!transfer.lines || transfer.lines.length === 0) return byStatus;
  const actionable = byStatus.filter((stage) =>
    hasActionableFulfillQty(stage, transfer.lines),
  );
  return actionable.length > 0 ? actionable : byStatus.filter((s) => s !== 'dispatch');
}

export function fulfillStageLabel(
  stage: TransferNegotiationStage,
  status: StoreTransferStatus,
): string {
  if (stage === 'approve') return 'Review request';
  if (stage === 'dispatch') {
    return status === 'DRAFT' ? 'Generate transfer' : 'Dispatch stock';
  }
  return 'Verify receipt';
}

export function fulfillStageTone(
  stage: TransferNegotiationStage,
): 'default' | 'primary' | 'warning' {
  if (stage === 'receive') return 'primary';
  if (stage === 'dispatch') return 'warning';
  return 'default';
}

/** Query key used to deep-link Fulfill → open negotiation for a transfer. */
export const FULFILL_FOCUS_QUERY = 'transferId' as const;

export function buildFulfillFocusPath(transferId: string): string {
  const q = new URLSearchParams({ [FULFILL_FOCUS_QUERY]: transferId });
  return `/inventory/internal-supply/fulfill?${q.toString()}`;
}
