/**
 * Partner Transfer Movements — line-grain report of stock that left via partner
 * dispatch and stock that arrived via partner import (posted receipts).
 */

import type { Pool } from 'pg';
import { Money } from '../../../utils/money.js';
import { getBusinessDate } from '../../../utils/dateRange.js';
import {
  escapeIlikePattern,
  normalizeInclusiveDateRange,
} from '../../../../../shared/store-issue/index.js';

export type PartnerTransferDirection = 'ALL' | 'OUTBOUND' | 'INBOUND';

export type PartnerTransferMovementRow = {
  documentId: string;
  documentNumber: string;
  postingDate: string;
  direction: 'OUTBOUND' | 'INBOUND';
  status: string;
  partnerName: string;
  storeName: string | null;
  productId: string | null;
  productName: string;
  sku: string | null;
  quantity: number;
  uomName: string | null;
  amount: number;
  postedByName: string | null;
  lotNumber: string | null;
};

export type PartnerTransferMovementsTotals = {
  outboundAmount: number;
  inboundAmount: number;
  netAmount: number;
  outboundQty: number;
  inboundQty: number;
  outboundLines: number;
  inboundLines: number;
};

export type PartnerTransferMovementsReport = {
  startDate: string;
  endDate: string;
  direction: PartnerTransferDirection;
  search: string;
  rows: PartnerTransferMovementRow[];
  totals: PartnerTransferMovementsTotals;
};

export type PartnerTransferMovementsParams = {
  startDate?: string;
  endDate?: string;
  direction?: unknown;
  search?: string;
};

function ymd(value: string | undefined, fallback: string): string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : fallback;
}

export function parsePartnerTransferDirection(raw: unknown): PartnerTransferDirection {
  const v = String(raw || 'ALL').toUpperCase();
  if (v === 'OUT' || v === 'OUTBOUND' || v === 'DISPATCH') return 'OUTBOUND';
  if (v === 'IN' || v === 'INBOUND' || v === 'IMPORT' || v === 'RECEIPT') return 'INBOUND';
  return 'ALL';
}

export function partnerTransferDirectionLabel(direction: string): string {
  if (direction === 'OUTBOUND') return 'Outbound';
  if (direction === 'INBOUND') return 'Inbound';
  return direction;
}

export function summarizePartnerTransferMovements(
  rows: Array<{ direction: string; quantity: number; amount: number }>,
): PartnerTransferMovementsTotals {
  let outboundAmount = 0;
  let inboundAmount = 0;
  let outboundQty = 0;
  let inboundQty = 0;
  let outboundLines = 0;
  let inboundLines = 0;
  for (const row of rows) {
    const amount = Number(row.amount) || 0;
    const quantity = Number(row.quantity) || 0;
    if (row.direction === 'OUTBOUND') {
      outboundAmount += amount;
      outboundQty += quantity;
      outboundLines += 1;
    } else if (row.direction === 'INBOUND') {
      inboundAmount += amount;
      inboundQty += quantity;
      inboundLines += 1;
    }
  }
  return {
    outboundAmount,
    inboundAmount,
    netAmount: outboundAmount - inboundAmount,
    outboundQty,
    inboundQty,
    outboundLines,
    inboundLines,
  };
}

function mapRow(r: Record<string, unknown>): PartnerTransferMovementRow {
  return {
    documentId: String(r.document_id),
    documentNumber: String(r.document_number),
    postingDate: String(r.posting_date).slice(0, 10),
    direction: r.direction === 'INBOUND' ? 'INBOUND' : 'OUTBOUND',
    status: String(r.status || ''),
    partnerName: String(r.partner_name || '—'),
    storeName: r.store_name != null ? String(r.store_name) : null,
    productId: r.product_id != null ? String(r.product_id) : null,
    productName: String(r.product_name || '—'),
    sku: r.sku != null ? String(r.sku) : null,
    quantity: Number(r.quantity) || 0,
    uomName: r.uom_name != null ? String(r.uom_name) : null,
    amount: Money.toNumber(Money.parseDb(String(r.amount ?? '0'))),
    postedByName: r.posted_by_name != null ? String(r.posted_by_name) : null,
    lotNumber: r.lot_number != null ? String(r.lot_number) : null,
  };
}

export async function generatePartnerTransferMovements(
  pool: Pool,
  params: PartnerTransferMovementsParams = {},
): Promise<PartnerTransferMovementsReport> {
  const today = getBusinessDate();
  const range = normalizeInclusiveDateRange(
    ymd(params.startDate, `${today.slice(0, 7)}-01`),
    ymd(params.endDate, today),
  );
  const startDate = range.startDate;
  const endDate = range.endDate;
  const direction = parsePartnerTransferDirection(params.direction);
  const searchRaw = String(params.search || '').trim().slice(0, 120);
  const search = escapeIlikePattern(searchRaw);

  const exists = await pool.query(
    `SELECT 1 FROM information_schema.tables
     WHERE table_schema = 'public' AND table_name = 'cross_tenant_dispatches'
     LIMIT 1`,
  );
  if (!exists.rows[0]) {
    return {
      startDate,
      endDate,
      direction,
      search: searchRaw,
      rows: [],
      totals: summarizePartnerTransferMovements([]),
    };
  }

  const sql = `
    WITH movements AS (
      SELECT
        d.id AS document_id,
        d.dispatch_number AS document_number,
        COALESCE(d.dispatched_at::date, d.dispatch_date)::date AS posting_date,
        'OUTBOUND'::text AS direction,
        d.status,
        tp.partner_name AS partner_name,
        sl.name AS store_name,
        l.product_id,
        l.product_name,
        l.sku,
        l.quantity_base AS quantity,
        COALESCE(NULLIF(TRIM(l.base_uom_name), ''), l.uom_name, 'PCS') AS uom_name,
        COALESCE(l.line_cost, 0) AS amount,
        COALESCE(poster.full_name, poster.email) AS posted_by_name,
        l.lot_number
      FROM cross_tenant_dispatch_lines l
      JOIN cross_tenant_dispatches d ON d.id = l.dispatch_id
      JOIN cross_tenant_trading_partners tp ON tp.id = d.partner_id
      LEFT JOIN store_locations sl ON sl.id = d.source_store_id
      LEFT JOIN users poster ON poster.id = d.dispatched_by_id
      WHERE d.status IN ('DISPATCH_AUTHORIZED', 'EXPORTED', 'ACKNOWLEDGED')
        AND COALESCE(d.dispatched_at::date, d.dispatch_date) BETWEEN $1::date AND $2::date

      UNION ALL

      SELECT
        i.id AS document_id,
        COALESCE(gr.receipt_number, i.dispatch_number) AS document_number,
        COALESCE(i.posted_at::date, gr.received_date::date, i.dispatch_date)::date AS posting_date,
        'INBOUND'::text AS direction,
        i.status,
        tp.partner_name AS partner_name,
        sl.name AS store_name,
        il.local_product_id AS product_id,
        COALESCE(p.name, il.sender_product_name) AS product_name,
        COALESCE(p.sku, il.sender_sku) AS sku,
        -- Posted inbound = stock that actually entered (accepted), never sender dispatch qty
        COALESCE(il.accepted_qty, 0) AS quantity,
        COALESCE(NULLIF(TRIM(il.sender_base_uom), ''), il.sender_uom_name, 'PCS') AS uom_name,
        ROUND(COALESCE(il.accepted_qty, 0) * COALESCE(il.sender_unit_cost, 0), 4) AS amount,
        COALESCE(receiver.full_name, receiver.email, importer.full_name, importer.email) AS posted_by_name,
        COALESCE(il.observed_lot_number, il.sender_lot_number) AS lot_number
      FROM cross_tenant_transfer_import_lines il
      JOIN cross_tenant_transfer_imports i ON i.id = il.import_id
      JOIN cross_tenant_trading_partners tp ON tp.id = i.partner_id
      LEFT JOIN store_locations sl ON sl.id = i.destination_store_id
      LEFT JOIN products p ON p.id = il.local_product_id
      LEFT JOIN goods_receipts gr ON gr.id = i.goods_receipt_id
      LEFT JOIN users receiver ON receiver.id = gr.received_by_id
      LEFT JOIN users importer ON importer.id = i.imported_by_id
      WHERE i.status = 'RECEIVED_POSTED'
        AND COALESCE(i.posted_at::date, gr.received_date::date, i.dispatch_date) BETWEEN $1::date AND $2::date
    )
    SELECT *
    FROM movements m
    WHERE ($3::text = 'ALL' OR m.direction = $3::text)
      AND (
        $4::text = ''
        OR m.document_number ILIKE '%' || $4 || '%' ESCAPE '\\'
        OR m.partner_name ILIKE '%' || $4 || '%' ESCAPE '\\'
        OR m.product_name ILIKE '%' || $4 || '%' ESCAPE '\\'
        OR COALESCE(m.sku, '') ILIKE '%' || $4 || '%' ESCAPE '\\'
        OR COALESCE(m.posted_by_name, '') ILIKE '%' || $4 || '%' ESCAPE '\\'
        OR COALESCE(m.lot_number, '') ILIKE '%' || $4 || '%' ESCAPE '\\'
      )
    ORDER BY m.posting_date DESC, m.document_number DESC, m.product_name ASC
  `;

  const result = await pool.query(sql, [startDate, endDate, direction, search]);
  const rows = result.rows.map((r) => mapRow(r as Record<string, unknown>));
  return {
    startDate,
    endDate,
    direction,
    search: searchRaw,
    rows,
    totals: summarizePartnerTransferMovements(rows),
  };
}
