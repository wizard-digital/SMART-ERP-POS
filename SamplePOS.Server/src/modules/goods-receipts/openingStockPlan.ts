/**
 * Opening stock import rules shared by the CSV import worker and the opening balance GRN.
 *
 * Opening stock is a cutover entry: one product may carry several batches, each batch is
 * identified by its batch number, and re-running the same file must not change stock.
 */
import type { PoolClient } from 'pg';
import Decimal from 'decimal.js';
import { normalizeLotDate } from '../../../../shared/inventory-lot/lotRules.js';
import { validateReceiptLot } from '../../../../shared/inventory-lot/lotValidation.js';
import type { DuplicateStrategy } from '../../../../shared/zod/importSchemas.js';

export interface OpeningStockItem {
  productId: string;
  productName: string;
  sku: string;
  quantity: number;
  costPrice: number;
  batchNumber?: string;
  expiryDate?: string | null;
  /** True when the same product appears on more than one row of the import file. */
  multiBatch?: boolean;
}

export interface ExistingOpeningBatch {
  id: string;
  productId: string;
  batchNumber: string;
  quantity: number;
  remainingQuantity: number;
  costPrice: number;
  expiryDate: string | null;
  sourceType: string | null;
  status: string;
  hasLaterMovements: boolean;
}

export interface OpeningProductState {
  trackExpiry: boolean;
  productType?: string;
  batches: ExistingOpeningBatch[];
  hasOperationalHistory: boolean;
}

export type OpeningStockDecision =
  | { kind: 'create'; batchNumber: string }
  | { kind: 'update'; batchNumber: string; existing: ExistingOpeningBatch }
  | { kind: 'skip'; batchNumber: string; existing?: ExistingOpeningBatch }
  | { kind: 'reject'; batchNumber: string; reason: string };

export function defaultOpeningBatchNumber(sku: string): string {
  return `IMP-INIT-${sku.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 40)}`;
}

export function expiryOpeningBatchNumber(sku: string, expiryDate: string): string {
  return `${defaultOpeningBatchNumber(sku)}-${expiryDate.replace(/-/g, '')}`;
}

function isGeneratedBatch(sku: string, batchNumber: string): boolean {
  const base = defaultOpeningBatchNumber(sku);
  return batchNumber === base || (batchNumber.startsWith(`${base}-`) && /^\d{8}$/.test(batchNumber.slice(base.length + 1)));
}

/** Resolve the batch number an opening stock row writes to. */
export function resolveOpeningBatchNumber(
  item: Pick<OpeningStockItem, 'sku' | 'batchNumber' | 'expiryDate' | 'multiBatch'>,
  existing: ExistingOpeningBatch[],
): string {
  const explicit = item.batchNumber?.trim();
  if (explicit) return explicit;

  const base = defaultOpeningBatchNumber(item.sku);
  const expiry = normalizeLotDate(item.expiryDate);
  const generated = existing.filter((b) => isGeneratedBatch(item.sku, b.batchNumber));

  if (!expiry) return base;

  const sameExpiry = generated.find((b) => b.expiryDate === expiry);
  if (sameExpiry) return sameExpiry.batchNumber;

  const hasSplitBatches = generated.some((b) => b.batchNumber !== base);
  if (item.multiBatch || hasSplitBatches) return expiryOpeningBatchNumber(item.sku, expiry);
  return base;
}

export function roundOpeningCost(cost: number): number {
  return new Decimal(cost).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
}

export function roundOpeningQuantity(qty: number): number {
  return new Decimal(qty).toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toNumber();
}

/** Decide what one opening stock row may do to the product's batches. */
export function planOpeningStockItem(
  item: OpeningStockItem,
  state: OpeningProductState,
  duplicateStrategy: DuplicateStrategy,
  businessDate: string,
): OpeningStockDecision {
  const batchNumber = resolveOpeningBatchNumber(item, state.batches);
  const expiry = normalizeLotDate(item.expiryDate);
  const existing = state.batches.find((b) => b.batchNumber === batchNumber);
  const qty = roundOpeningQuantity(item.quantity);
  const cost = roundOpeningCost(item.costPrice);
  const reject = (reason: string): OpeningStockDecision => ({ kind: 'reject', batchNumber, reason });

  if (!(qty > 0)) return reject('Opening quantity must be greater than zero');
  if (state.productType === 'service') return reject(`${item.sku} is a service product and cannot hold stock`);
  if (batchNumber.length > 100) return reject('Batch number must be 100 characters or fewer');

  if (duplicateStrategy === 'SKIP' && (existing || state.hasOperationalHistory)) {
    return { kind: 'skip', batchNumber, existing };
  }

  if (existing && duplicateStrategy === 'UPDATE') {
    const unchanged =
      roundOpeningQuantity(existing.quantity) === qty &&
      roundOpeningCost(existing.costPrice) === cost &&
      existing.expiryDate === expiry;
    if (unchanged) return { kind: 'skip', batchNumber, existing };
  }

  const validation = validateReceiptLot(
    { trackExpiry: state.trackExpiry },
    qty,
    { receivedDate: businessDate, expiryDate: expiry },
    businessDate,
  );
  if (!validation.valid) return reject(validation.error ?? 'Invalid opening stock batch');

  if (state.hasOperationalHistory) {
    return reject(
      `${item.sku} already has stock recorded outside opening stock. Use a stock adjustment or goods receipt instead.`,
    );
  }

  if (!existing) return { kind: 'create', batchNumber };

  if (duplicateStrategy === 'FAIL') {
    return reject(`Batch ${batchNumber} already exists for ${item.sku}`);
  }
  if (existing.sourceType !== 'OPENING_BALANCE') {
    return reject(`Batch ${batchNumber} for ${item.sku} was not created by an opening stock import`);
  }
  if (existing.hasLaterMovements || roundOpeningQuantity(existing.remainingQuantity) !== roundOpeningQuantity(existing.quantity)) {
    return reject(
      `Batch ${batchNumber} for ${item.sku} has already been used. Use a stock adjustment to change its quantity.`,
    );
  }
  if (existing.status !== 'ACTIVE' && existing.status !== 'DEPLETED') {
    return reject(`Batch ${batchNumber} for ${item.sku} is ${existing.status} and cannot be changed by import`);
  }
  if (roundOpeningCost(existing.costPrice) !== cost) {
    return reject(
      `Batch ${batchNumber} for ${item.sku} is valued at ${existing.costPrice}. Its cost cannot be changed by import; use a new batch number.`,
    );
  }
  if (existing.expiryDate !== expiry) {
    return reject(
      `Batch ${batchNumber} for ${item.sku} has expiry ${existing.expiryDate ?? 'none'}. Change it in Batch Management, or use a new batch number.`,
    );
  }
  return { kind: 'update', batchNumber, existing };
}

/** Load the current batch state for the products in an opening stock import. */
export async function loadOpeningProductStates(
  client: PoolClient,
  productIds: string[],
): Promise<Map<string, OpeningProductState>> {
  const ids = [...new Set(productIds)];
  const states = new Map<string, OpeningProductState>();
  if (ids.length === 0) return states;

  const products = await client.query<{ id: string; track_expiry: boolean; product_type: string }>(
    `SELECT id, COALESCE(track_expiry, false) AS track_expiry, COALESCE(product_type, 'inventory') AS product_type
     FROM products WHERE id = ANY($1::uuid[])`,
    [ids],
  );
  for (const p of products.rows) {
    states.set(p.id, {
      trackExpiry: p.track_expiry,
      productType: p.product_type,
      batches: [],
      hasOperationalHistory: false,
    });
  }

  const batches = await client.query(
    `SELECT b.id, b.product_id, b.batch_number, b.quantity, b.remaining_quantity, b.cost_price,
            b.expiry_date, b.source_type, COALESCE(b.status::text, 'ACTIVE') AS status,
            EXISTS (
              SELECT 1 FROM stock_movements sm
              WHERE sm.batch_id = b.id AND sm.movement_type::text <> 'OPENING_BALANCE'
            ) AS has_later_movements
     FROM inventory_batches b
     WHERE b.product_id = ANY($1::uuid[])
     ORDER BY b.created_at ASC
     FOR UPDATE OF b`,
    [ids],
  );
  for (const b of batches.rows) {
    const state = states.get(b.product_id);
    if (!state) continue;
    const batch: ExistingOpeningBatch = {
      id: b.id,
      productId: b.product_id,
      batchNumber: b.batch_number,
      quantity: Number(b.quantity),
      remainingQuantity: Number(b.remaining_quantity),
      costPrice: Number(b.cost_price),
      expiryDate: normalizeLotDate(b.expiry_date),
      sourceType: b.source_type ?? null,
      status: b.status,
      hasLaterMovements: Boolean(b.has_later_movements),
    };
    state.batches.push(batch);
    if (batch.sourceType !== 'OPENING_BALANCE' && (batch.remainingQuantity > 0 || batch.hasLaterMovements)) {
      state.hasOperationalHistory = true;
    }
  }

  const movements = await client.query<{ product_id: string }>(
    `SELECT DISTINCT product_id FROM stock_movements
     WHERE product_id = ANY($1::uuid[]) AND movement_type::text <> 'OPENING_BALANCE'`,
    [ids],
  );
  for (const m of movements.rows) {
    const state = states.get(m.product_id);
    if (state) state.hasOperationalHistory = true;
  }
  return states;
}
