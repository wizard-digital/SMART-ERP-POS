/**
 * Store stock import rules.
 *
 * The file quantity is the quantity that store should hold for the batch.
 * Other stores keep their current balances. Re-importing the same quantity is a no-op.
 */

import { normalizeLotDate } from '../../../../shared/inventory-lot/lotRules.js';

export interface StoreStockItem {
  productId: string;
  sku: string;
  quantity: number;
  costPrice: number;
  batchNumber?: string;
  expiryDate?: string | null;
}

export interface ExistingStoreBatch {
  id: string;
  batchNumber: string;
  remainingQuantity: number;
  storeQuantity: number;
  costPrice: number;
  expiryDate: string | null;
  status: string;
}

export type StoreStockDecision =
  | { kind: 'create'; batchNumber: string }
  | { kind: 'add'; batchNumber: string; existing: ExistingStoreBatch; quantityDelta: number }
  | { kind: 'skip'; batchNumber: string }
  | { kind: 'reject'; batchNumber: string; reason: string };

export function storeStockBatchNumber(
  sku: string,
  expiryDate: string | null | undefined,
  explicit?: string,
): string {
  const batch = explicit?.trim();
  if (batch) return batch;
  const safe = sku.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 40);
  const expiry = normalizeLotDate(expiryDate);
  if (expiry) return `SHOP-${safe}-${expiry.replace(/-/g, '')}`;
  return `SHOP-${safe}`;
}

export function planStoreStockItem(
  item: StoreStockItem,
  existing: ExistingStoreBatch | undefined,
): StoreStockDecision {
  const batchNumber = storeStockBatchNumber(item.sku, item.expiryDate, item.batchNumber);
  const reject = (reason: string): StoreStockDecision => ({ kind: 'reject', batchNumber, reason });
  const qty = Number(item.quantity);
  if (!(qty > 0)) return reject('Store quantity must be greater than zero');
  if (batchNumber.length > 100) return reject('Batch number must be 100 characters or fewer');

  if (!existing) return { kind: 'create', batchNumber };

  if (existing.status !== 'ACTIVE' && existing.status !== 'DEPLETED') {
    return reject(`Batch ${batchNumber} for ${item.sku} is ${existing.status} and cannot receive store stock`);
  }

  const wantedExpiry = normalizeLotDate(item.expiryDate);
  if ((existing.expiryDate ?? null) !== (wantedExpiry ?? null)) {
    return reject(
      `Batch ${batchNumber} for ${item.sku} expires ${existing.expiryDate ?? 'with no date'}. Use a different Batch Number for expiry ${wantedExpiry ?? 'none'}.`,
    );
  }

  if (Math.abs(existing.costPrice - item.costPrice) > 0.009) {
    return reject(
      `Batch ${batchNumber} for ${item.sku} is valued at ${existing.costPrice}. Store stock cannot change that cost; use a new Batch Number.`,
    );
  }

  const delta = Number((qty - existing.storeQuantity).toFixed(4));
  if (delta === 0) return { kind: 'skip', batchNumber };
  if (delta < 0) {
    return reject(
      `Batch ${batchNumber} for ${item.sku} already has ${existing.storeQuantity} on this store. Use a stock adjustment to reduce it.`,
    );
  }
  if (existing.storeQuantity > 0) {
    return reject(
      `Batch ${batchNumber} for ${item.sku} already has ${existing.storeQuantity} on this store. Use a stock adjustment to change it.`,
    );
  }
  return { kind: 'add', batchNumber, existing, quantityDelta: delta };
}
