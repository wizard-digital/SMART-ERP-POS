/**
 * Store transfer / Internal Supply audit presentation SSOT.
 * Collapses one-step override cascades so operators see who did what without noise.
 */

import type { StoreTransferAuditEvent } from '../types/storeTransfer.js';

const OVERRIDE_CASCADE = new Set([
  'DISPATCHED',
  'RECEIVED',
  'COMPLETED',
  'INVENTORY_DEDUCTED',
  'IN_TRANSIT',
]);

export const STORE_TRANSFER_AUDIT_LABELS: Record<string, string> = {
  CREATED: 'Requested',
  APPROVED: 'Approved',
  PARTIALLY_APPROVED: 'Partially approved',
  DISPATCHED: 'Dispatched',
  PARTIALLY_DISPATCHED: 'Partially dispatched',
  RECEIVED: 'Received',
  PARTIALLY_RECEIVED: 'Partially received',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
  INVENTORY_DEDUCTED: 'Stock moved to transit',
  OVERRIDE_EXECUTED: 'Completed in one step (override)',
  APPROVAL_DRAFT_SAVED: 'Approval draft saved',
};

export type StoreTransferAuditDisplayRow = {
  id: string;
  eventType: string;
  label: string;
  userName: string | null;
  userRole: string | null;
  createdAt: string;
  detail: string | null;
};

function eventSecondKey(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toISOString().slice(0, 19);
}

export function labelStoreTransferAuditEvent(eventType: string): string {
  return STORE_TRANSFER_AUDIT_LABELS[eventType] ?? eventType.replace(/_/g, ' ');
}

/**
 * Present audit events for UI/PDF:
 * - human labels
 * - actor name
 * - when OVERRIDE_EXECUTED lands, drop same-second cascade noise (DISPATCHED/RECEIVED/COMPLETED…)
 */
export function presentStoreTransferAudit(
  events: StoreTransferAuditEvent[] | null | undefined,
): StoreTransferAuditDisplayRow[] {
  const rows = [...(events ?? [])];
  if (rows.length === 0) return [];

  const override = rows.find((e) => e.eventType === 'OVERRIDE_EXECUTED');
  const overrideKey = override ? eventSecondKey(override.createdAt) : null;
  const hide = new Set<string>();

  if (override && overrideKey) {
    for (const ev of rows) {
      if (ev.id === override.id) continue;
      if (
        OVERRIDE_CASCADE.has(ev.eventType) &&
        eventSecondKey(ev.createdAt) === overrideKey
      ) {
        hide.add(ev.id);
      }
    }
  }

  return rows
    .filter((ev) => !hide.has(ev.id))
    .map((ev) => {
      const reason =
        typeof ev.payload?.overrideReason === 'string'
          ? ev.payload.overrideReason
          : typeof ev.payload?.reason === 'string'
            ? ev.payload.reason
            : null;
      return {
        id: ev.id,
        eventType: ev.eventType,
        label: labelStoreTransferAuditEvent(ev.eventType),
        userName: ev.userName?.trim() || null,
        userRole: ev.userRole?.trim() || null,
        createdAt: ev.createdAt,
        detail: reason,
      };
    });
}
