/**
 * Store transfer / Internal Supply requisition print body.
 */

import type { LayoutContext } from '../baseDocumentLayout.js';
import { Layout } from '../baseDocumentLayout.js';
import type { StoreTransfer } from '../../../../../shared/types/storeTransfer.js';
import { presentStoreTransferAudit } from '../../../../../shared/utils/storeTransferAuditSsot.js';
import {
  storeTransferStatusLabel,
  storeTransferWorkflowModeLabel,
} from '../../../../../shared/utils/storeTransferStatusSsot.js';
import { displayQtyFromBase } from '../../../../../shared/utils/po-line-uom.js';
import { canonicalizeEntryUomLabel } from '../../../../../shared/utils/entryUomSsot.js';

export interface StoreTransferBodyData {
  header: {
    transferNumber: string;
    status: string;
    workflowMode: string;
    route: string;
    notes: string | null;
    requestedBy: string | null;
    approvedBy: string | null;
    dispatchedBy: string | null;
    receivedBy: string | null;
    createdAt: string;
  };
  items: Array<{
    productName: string;
    sku: string | null;
    lotNumber: string | null;
    /** Always non-empty for print (falls back to Base). */
    uom: string;
    conversionFactor: string;
    requested: string;
    approved: string;
    dispatched: string;
    received: string;
  }>;
  audit: Array<{
    label: string;
    userName: string | null;
    createdAt: string;
    detail: string | null;
  }>;
}

function entryUomLabel(uomName: string | null | undefined): string {
  return canonicalizeEntryUomLabel(uomName);
}

export function toStoreTransferBodyData(
  doc: StoreTransfer,
  storeLabels: { source: string; destination: string },
): StoreTransferBodyData {
  return {
    header: {
      transferNumber: doc.transferNumber,
      status: doc.status,
      workflowMode: doc.workflowMode,
      route: `${storeLabels.source} → ${storeLabels.destination}`,
      notes: doc.notes ?? null,
      requestedBy: doc.createdByName ?? null,
      approvedBy: doc.approvedByName ?? null,
      dispatchedBy: doc.dispatchedByName ?? null,
      receivedBy: doc.receivedByName ?? null,
      createdAt: doc.createdAt,
    },
    items: (doc.lines ?? []).map((line) => {
      const factor = line.conversionFactor ?? '1';
      const uom = entryUomLabel(line.uomName);
      return {
        productName: line.productName || `Line ${line.lineNumber}`,
        sku: line.sku ?? null,
        lotNumber: line.lotNumber ?? null,
        uom,
        conversionFactor: String(factor),
        requested: displayQtyFromBase(line.quantity, factor),
        approved:
          line.quantityApproved == null
            ? '—'
            : displayQtyFromBase(line.quantityApproved, factor),
        dispatched: displayQtyFromBase(line.quantityDispatched, factor),
        received: displayQtyFromBase(line.quantityReceived, factor),
      };
    }),
    audit: presentStoreTransferAudit(doc.auditEvents).map((row) => ({
      label: row.label,
      userName: row.userName,
      createdAt: row.createdAt,
      detail: row.detail,
    })),
  };
}

function fmtDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-US', { timeZone: 'Africa/Kampala' });
}

export function renderStoreTransferBody(ctx: LayoutContext, data: StoreTransferBodyData): void {
  Layout.kvGrid(ctx, [
    { label: 'Document', value: data.header.transferNumber },
    { label: 'Status', value: storeTransferStatusLabel(data.header.status) },
    { label: 'Mode', value: storeTransferWorkflowModeLabel(data.header.workflowMode) },
    { label: 'Route', value: data.header.route },
    { label: 'Requested by', value: data.header.requestedBy ?? '—' },
    { label: 'Approved by', value: data.header.approvedBy ?? '—' },
    { label: 'Dispatched by', value: data.header.dispatchedBy ?? '—' },
    { label: 'Received by', value: data.header.receivedBy ?? '—' },
    { label: 'Created', value: fmtDateTime(data.header.createdAt) },
  ]);

  if (data.header.notes) {
    Layout.sectionTitle(ctx, 'Notes');
    Layout.text(ctx, data.header.notes);
  }

  Layout.sectionTitle(ctx, 'Lines');
  Layout.table(ctx, data.items, [
    {
      header: 'Product',
      key: 'productName' as const,
      width: 0.28,
      wrap: true,
      format: (v, row) => {
        const r = row as StoreTransferBodyData['items'][number];
        const bits = [String(v)];
        if (r.sku) bits.push(`(${r.sku})`);
        if (r.lotNumber) bits.push(`Lot ${r.lotNumber}`);
        return bits.join(' ');
      },
    },
    {
      header: 'UoM',
      key: 'uom' as const,
      width: 0.1,
      align: 'center' as const,
    },
    { header: 'Req', key: 'requested' as const, width: 0.12, align: 'right' as const },
    { header: 'Appr', key: 'approved' as const, width: 0.12, align: 'right' as const },
    { header: 'Disp', key: 'dispatched' as const, width: 0.12, align: 'right' as const },
    { header: 'Recv', key: 'received' as const, width: 0.12, align: 'right' as const },
  ]);

  if (data.audit.length > 0) {
    Layout.sectionTitle(ctx, 'Audit history');
    Layout.table(ctx, data.audit, [
      { header: 'Event', key: 'label' as const, width: 0.28 },
      {
        header: 'User',
        key: 'userName' as const,
        width: 0.22,
        format: (v) => (v ? String(v) : '—'),
      },
      {
        header: 'When',
        key: 'createdAt' as const,
        width: 0.28,
        format: (v) => fmtDateTime(String(v)),
      },
      {
        header: 'Detail',
        key: 'detail' as const,
        width: 0.22,
        format: (v) => (v ? String(v) : '—'),
      },
    ]);
  }
}
