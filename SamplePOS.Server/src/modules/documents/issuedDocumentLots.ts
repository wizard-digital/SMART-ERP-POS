/**
 * Issued lots for customer documents.
 * Sale and delivery-note lines store only the primary batch. FEFO can consume
 * several batches; stock_movements is the issued-lot source of truth.
 */
import type { Pool, PoolClient } from 'pg';

export type IssuedLot = {
  productId: string;
  batchNumber: string | null;
  expiryDate: string | null;
  quantity: number;
};

export type DocumentLineLot = {
  batchNumber: string | null;
  expiryDate: string | null;
};

type Queryable = Pool | PoolClient;

function isoDateOnly(value: unknown): string | null {
  if (!value) return null;
  if (typeof value === 'string') {
    const match = value.match(/^(\d{4}-\d{2}-\d{2})/);
    return match ? match[1] : null;
  }
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const year = value.getFullYear();
    const month = String(value.getMonth() + 1).padStart(2, '0');
    const day = String(value.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }
  return null;
}

function alignedJoin(values: Array<string | null | undefined>): string | null {
  const parts = values.map((value) => value?.trim() || '');
  if (!parts.some(Boolean)) return null;
  if (parts.length === 1) return parts[0] || null;
  return parts.map((part) => part || '—').join('; ');
}

export function summarizeIssuedLots(lots: IssuedLot[]): DocumentLineLot {
  const merged: IssuedLot[] = [];
  for (const lot of lots) {
    const previous = merged[merged.length - 1];
    if (
      previous &&
      previous.batchNumber === lot.batchNumber &&
      previous.expiryDate === lot.expiryDate
    ) {
      previous.quantity += lot.quantity;
      continue;
    }
    merged.push({ ...lot });
  }
  return {
    batchNumber: alignedJoin(merged.map((lot) => lot.batchNumber)),
    expiryDate: alignedJoin(merged.map((lot) => lot.expiryDate)),
  };
}

export function assignIssuedLotsToLines(
  lines: Array<{ productId?: string | null; quantity: number; baseQty?: number | null }>,
  movements: IssuedLot[],
): DocumentLineLot[] {
  const remaining = movements.map((lot) => ({ ...lot, quantity: Number(lot.quantity) || 0 }));
  return lines.map((line) => {
    const productId = line.productId?.trim();
    if (!productId) return { batchNumber: null, expiryDate: null };
    const needStart = Number(line.baseQty ?? line.quantity) || 0;
    let need = needStart;
    const taken: IssuedLot[] = [];
    for (const lot of remaining) {
      if (lot.productId !== productId || lot.quantity <= 0.0000001) continue;
      const take = need > 0.0000001 ? Math.min(lot.quantity, need) : lot.quantity;
      if (take <= 0.0000001) continue;
      taken.push({ ...lot, quantity: take });
      lot.quantity -= take;
      if (need > 0.0000001) need -= take;
      if (needStart > 0.0000001 && need <= 0.0000001) break;
    }
    if (taken.length === 0) {
      const fallback = remaining.filter((lot) => lot.productId === productId && lot.quantity > 0.0000001);
      return summarizeIssuedLots(fallback);
    }
    return summarizeIssuedLots(taken);
  });
}

async function loadIssuedLots(
  pool: Queryable,
  referenceType: 'SALE' | 'DELIVERY_NOTE',
  referenceId: string,
  movementType: 'SALE' | 'DELIVERY',
): Promise<IssuedLot[]> {
  const result = await pool.query(
    `SELECT
        sm.product_id AS "productId",
        COALESCE(ib.batch_number, pl.lot_number) AS "batchNumber",
        COALESCE(ib.expiry_date, pl.expiry_date) AS "expiryDate",
        sm.quantity
     FROM stock_movements sm
     LEFT JOIN inventory_batches ib ON ib.id = sm.batch_id
     LEFT JOIN product_lots pl ON pl.id = sm.batch_id
     WHERE sm.reference_id = $1
       AND sm.reference_type = $2
       AND sm.movement_type = $3
     ORDER BY sm.created_at, sm.id`,
    [referenceId, referenceType, movementType],
  );
  return result.rows.map((row) => ({
    productId: String(row.productId),
    batchNumber: (row.batchNumber as string | null) ?? null,
    expiryDate: isoDateOnly(row.expiryDate),
    quantity: Number(row.quantity) || 0,
  }));
}

async function loadSaleItemFallbacks(pool: Queryable, saleId: string): Promise<IssuedLot[]> {
  const result = await pool.query(
    `SELECT
        si.product_id AS "productId",
        COALESCE(ib.batch_number, pl.lot_number) AS "batchNumber",
        COALESCE(ib.expiry_date, pl.expiry_date) AS "expiryDate",
        COALESCE(si.base_qty, si.quantity) AS quantity
     FROM sale_items si
     LEFT JOIN inventory_batches ib ON ib.id = si.batch_id
     LEFT JOIN product_lots pl ON pl.id = COALESCE(si.product_lot_id, si.batch_id)
     WHERE si.sale_id = $1
       AND si.product_id IS NOT NULL
     ORDER BY si.created_at, si.id`,
    [saleId],
  );
  return result.rows
    .filter((row) => row.batchNumber || row.expiryDate)
    .map((row) => ({
      productId: String(row.productId),
      batchNumber: (row.batchNumber as string | null) ?? null,
      expiryDate: isoDateOnly(row.expiryDate),
      quantity: Number(row.quantity) || 0,
    }));
}

async function loadDeliveryLineFallbacks(pool: Queryable, deliveryNoteId: string): Promise<IssuedLot[]> {
  const result = await pool.query(
    `SELECT
        dnl.product_id AS "productId",
        ib.batch_number AS "batchNumber",
        ib.expiry_date AS "expiryDate",
        dnl.quantity_delivered AS quantity
     FROM delivery_note_lines dnl
     LEFT JOIN inventory_batches ib ON ib.id = dnl.batch_id
     WHERE dnl.delivery_note_id = $1
     ORDER BY dnl.created_at, dnl.id`,
    [deliveryNoteId],
  );
  return result.rows
    .filter((row) => row.batchNumber || row.expiryDate)
    .map((row) => ({
      productId: String(row.productId),
      batchNumber: (row.batchNumber as string | null) ?? null,
      expiryDate: isoDateOnly(row.expiryDate),
      quantity: Number(row.quantity) || 0,
    }));
}

export async function loadSaleDocumentLots(
  pool: Queryable,
  saleId: string,
  lines: Array<{ productId?: string | null; quantity: number; baseQty?: number | null }>,
): Promise<DocumentLineLot[]> {
  const movements = await loadIssuedLots(pool, 'SALE', saleId, 'SALE');
  const source = movements.length > 0 ? movements : await loadSaleItemFallbacks(pool, saleId);
  return assignIssuedLotsToLines(lines, source);
}

export async function loadDeliveryNoteDocumentLots(
  pool: Queryable,
  deliveryNoteId: string,
  lines: Array<{ productId?: string | null; quantity: number; baseQty?: number | null }>,
): Promise<DocumentLineLot[]> {
  const movements = await loadIssuedLots(pool, 'DELIVERY_NOTE', deliveryNoteId, 'DELIVERY');
  const source = movements.length > 0 ? movements : await loadDeliveryLineFallbacks(pool, deliveryNoteId);
  return assignIssuedLotsToLines(lines, source);
}
