/**
 * Partner dispatch (cross-tenant transfer out) print body — dispatched item list.
 */

import type { LayoutContext } from '../baseDocumentLayout.js';
import { Layout } from '../baseDocumentLayout.js';
import { Money } from '../../../utils/money.js';
import type { DispatchDocument } from '../../../../../shared/cross-tenant-transfer/types.js';

export interface PartnerDispatchBodyData {
  header: {
    dispatchNumber: string;
    status: string;
    partnerName: string;
    partnerTenantId: string;
    sourceStore: string;
    dispatchDate: string;
    dispatchedBy: string | null;
    dispatchedAt: string | null;
    totalCost: string;
    manifestSha256: string | null;
    notes: string | null;
  };
  items: Array<{
    lineNumber: number;
    productName: string;
    sku: string;
    quantity: string;
    lotExpiry: string;
    unitCost: string;
    lineCost: string;
  }>;
}

function fmtMoney(n: number): string {
  return Money.formatCurrency(n);
}

function fmtDateTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-GB', { hour12: false });
}

function hasPostedCost(status: string): boolean {
  const s = String(status || '').toUpperCase();
  return s !== 'DRAFT' && s !== 'CANCELLED';
}

export function toPartnerDispatchBodyData(doc: DispatchDocument): PartnerDispatchBodyData {
  const showCost = hasPostedCost(doc.status);
  return {
    header: {
      dispatchNumber: doc.dispatchNumber,
      status: String(doc.status || '').replaceAll('_', ' '),
      partnerName: doc.partnerName,
      partnerTenantId: doc.partnerTenantId,
      sourceStore: doc.sourceStoreName ?? '—',
      dispatchDate: doc.dispatchDate,
      dispatchedBy: doc.dispatchedByName,
      dispatchedAt: doc.dispatchedAt,
      totalCost: showCost ? fmtMoney(doc.totalCost) : '—',
      manifestSha256: doc.manifestSha256,
      notes: doc.notes,
    },
    items: doc.lines.map((l) => {
      const lotBits: string[] = [];
      if (l.lotNumber) lotBits.push(l.lotNumber);
      if (l.expiryDate) lotBits.push(`exp ${l.expiryDate}`);
      return {
        lineNumber: l.lineNumber,
        productName: l.productName,
        sku: l.sku || '—',
        quantity: `${l.quantityBase} ${l.baseUomName}`.trim(),
        lotExpiry: lotBits.length > 0 ? lotBits.join(' · ') : showCost ? '—' : 'FEFO at dispatch',
        unitCost: showCost ? fmtMoney(l.unitCost) : '—',
        lineCost: showCost ? fmtMoney(l.lineCost) : '—',
      };
    }),
  };
}

export function renderPartnerDispatchBody(ctx: LayoutContext, data: PartnerDispatchBodyData): void {
  Layout.kvGrid(ctx, [
    { label: 'Dispatch', value: data.header.dispatchNumber },
    { label: 'Status', value: data.header.status },
    { label: 'Partner', value: data.header.partnerName },
    { label: 'Partner tenant', value: data.header.partnerTenantId || '—' },
    { label: 'Source store', value: data.header.sourceStore },
    { label: 'Dispatch date', value: data.header.dispatchDate },
    { label: 'Dispatched by', value: data.header.dispatchedBy ?? '—' },
    { label: 'Dispatched at', value: fmtDateTime(data.header.dispatchedAt) },
    { label: 'Total cost (FEFO)', value: data.header.totalCost },
    {
      label: 'Manifest SHA-256',
      value: data.header.manifestSha256
        ? `${data.header.manifestSha256.slice(0, 16)}…`
        : '—',
    },
  ]);

  if (data.header.notes) {
    Layout.sectionTitle(ctx, 'Notes');
    Layout.text(ctx, data.header.notes);
  }

  Layout.sectionTitle(ctx, 'Dispatched items');
  Layout.table(ctx, data.items, [
    { header: '#', key: 'lineNumber' as const, width: 0.06, align: 'right' as const },
    {
      header: 'Product',
      key: 'productName' as const,
      width: 0.28,
      wrap: true,
      format: (v, row) => {
        const r = row as PartnerDispatchBodyData['items'][number];
        return r.sku && r.sku !== '—' ? `${String(v)} (${r.sku})` : String(v);
      },
    },
    { header: 'Qty', key: 'quantity' as const, width: 0.14, align: 'right' as const },
    { header: 'Lot / expiry', key: 'lotExpiry' as const, width: 0.2 },
    { header: 'Unit cost', key: 'unitCost' as const, width: 0.16, align: 'right' as const },
    { header: 'Line cost', key: 'lineCost' as const, width: 0.16, align: 'right' as const },
  ]);

  if (data.header.totalCost !== '—') {
    Layout.amountInWords(ctx, data.header.totalCost, { caption: 'Total cost in words' });
  }
}
