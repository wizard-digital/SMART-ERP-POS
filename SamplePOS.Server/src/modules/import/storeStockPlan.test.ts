import { describe, expect, it } from '@jest/globals';
import { planStoreStockItem, storeStockBatchNumber } from './storeStockPlan.js';

describe('store stock plan', () => {
  it('builds a stable shop batch number from SKU and expiry', () => {
    expect(storeStockBatchNumber('SKU-40', '2028-04-30')).toBe('SHOP-SKU-40-20280430');
    expect(storeStockBatchNumber('SKU-40', '2028-04-30', 'LOT-A')).toBe('LOT-A');
  });

  it('creates a new batch, adds store quantity once, and skips an identical re-import', () => {
    const item = {
      productId: 'p1',
      sku: 'SKU-40',
      quantity: 12,
      costPrice: 100,
      expiryDate: '2028-04-30',
    };
    expect(planStoreStockItem(item, undefined)).toEqual({
      kind: 'create',
      batchNumber: 'SHOP-SKU-40-20280430',
    });

    const existing = {
      id: 'b1',
      batchNumber: 'SHOP-SKU-40-20280430',
      remainingQuantity: 40,
      storeQuantity: 0,
      costPrice: 100,
      expiryDate: '2028-04-30',
      status: 'ACTIVE',
    };
    expect(planStoreStockItem(item, existing)).toMatchObject({ kind: 'add', quantityDelta: 12 });
    expect(planStoreStockItem(item, { ...existing, remainingQuantity: 52, storeQuantity: 12 })).toEqual({
      kind: 'skip',
      batchNumber: 'SHOP-SKU-40-20280430',
    });
  });

  it('rejects a different expiry, cost, or a later quantity change', () => {
    const item = {
      productId: 'p1',
      sku: 'SKU-40',
      quantity: 12,
      costPrice: 100,
      expiryDate: '2028-04-30',
    };
    const existing = {
      id: 'b1',
      batchNumber: 'LOT-A',
      remainingQuantity: 40,
      storeQuantity: 0,
      costPrice: 100,
      expiryDate: '2027-01-31',
      status: 'ACTIVE',
    };
    expect(planStoreStockItem({ ...item, batchNumber: 'LOT-A' }, existing).kind).toBe('reject');
    expect(planStoreStockItem({ ...item, batchNumber: 'LOT-A', expiryDate: '2027-01-31', costPrice: 90 }, existing).kind).toBe('reject');
    expect(planStoreStockItem({ ...item, batchNumber: 'LOT-A', expiryDate: '2027-01-31' }, { ...existing, expiryDate: '2027-01-31', storeQuantity: 5 }).kind).toBe('reject');
  });
});
