import { describe, expect, it } from '@jest/globals';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { utils, write } from 'xlsx';
import { convertExcelToCsvIfNeeded } from './importController.js';
import { normalizeDateString } from './importWorker.js';
import { ProductImportTracker, productNameKey, validateProductStockFields } from './productImportRows.js';
import {
  planOpeningStockItem,
  resolveOpeningBatchNumber,
  type ExistingOpeningBatch,
} from '../goods-receipts/openingStockPlan.js';

const batch = (over: Partial<ExistingOpeningBatch> = {}): ExistingOpeningBatch => ({
  id: 'b1',
  productId: 'p1',
  batchNumber: 'IMP-INIT-S1',
  quantity: 10,
  remainingQuantity: 10,
  costPrice: 5,
  expiryDate: '2030-01-01',
  sourceType: 'OPENING_BALANCE',
  status: 'ACTIVE',
  hasLaterMovements: false,
  ...over,
});

describe('product import rows', () => {
  it('normalises look-alike names', () => {
    expect(productNameKey('Duloxetine 30mgs UK')).toBe(productNameKey('duloxetine 30 mg uk '));
    expect(productNameKey('Duloxetine 30mg')).not.toBe(productNameKey('Duloxetine 60mg'));
  });

  it('requires quantity when batch details are given', () => {
    expect(validateProductStockFields({ quantityOnHand: 0, expiryDate: '2030-01-01' })).toMatch(/Expiry Date/);
    expect(validateProductStockFields({ quantityOnHand: 0, batchNumber: 'B' })).toMatch(/Batch Number/);
    expect(validateProductStockFields({ quantityOnHand: 0 })).toBeNull();
    expect(validateProductStockFields({ quantityOnHand: 2, expiryDate: '2030-01-01' })).toBeNull();
  });

  it('accepts distinct batches and rejects repeats', () => {
    const t = new ProductImportTracker(new Set(['s1']));
    const row = { sku: 'S1', name: 'Item', quantityOnHand: 1, expiryDate: '2030-01-01', costPrice: 2 };
    expect(t.accept(row, 1).ok).toBe(true);
    expect(t.accept({ ...row, sku: 's1', expiryDate: '2030-02-01', costPrice: 3 }, 2).ok).toBe(true);
    expect(t.accept(row, 3)).toMatchObject({ ok: false, type: 'DUPLICATE' });
  });

  it('treats repeated SKUs without batch details as duplicates', () => {
    const t = new ProductImportTracker(new Set(['s1']));
    expect(t.accept({ sku: 'S1', name: 'Item' }, 1).ok).toBe(true);
    expect(t.accept({ sku: 'S1', name: 'Item' }, 2)).toMatchObject({ ok: false, type: 'DUPLICATE' });
    expect(t.accept({ sku: 'S1', name: 'Item', quantityOnHand: 1, expiryDate: '2030-01-01' }, 3).ok).toBe(false);
  });
});

describe('opening stock plan', () => {
  const item = { productId: 'p1', productName: 'Item', sku: 'S1', quantity: 10, costPrice: 5, expiryDate: '2030-01-01' };
  const state = (b: ExistingOpeningBatch[], hasOperationalHistory = false) => ({
    trackExpiry: true, batches: b, hasOperationalHistory,
  });

  it('keeps the legacy batch name and splits multi-batch rows', () => {
    expect(resolveOpeningBatchNumber(item, [])).toBe('IMP-INIT-S1');
    expect(resolveOpeningBatchNumber({ ...item, multiBatch: true }, [])).toBe('IMP-INIT-S1-20300101');
    expect(resolveOpeningBatchNumber({ ...item, multiBatch: true }, [batch()])).toBe('IMP-INIT-S1');
    expect(resolveOpeningBatchNumber(item, [batch({ batchNumber: 'IMP-INIT-S1-20300101' })])).toBe('IMP-INIT-S1-20300101');
  });

  it('skips identical re-imports even after the stock has expired', () => {
    expect(planOpeningStockItem(item, state([batch()]), 'UPDATE', '2031-01-01').kind).toBe('skip');
  });

  it('rejects changes to used batches', () => {
    const d = planOpeningStockItem({ ...item, quantity: 4 }, state([batch({ remainingQuantity: 8 })]), 'UPDATE', '2029-01-01');
    expect(d.kind).toBe('reject');
  });

  it('rejects expiry changes on an existing batch', () => {
    const d = planOpeningStockItem({ ...item, expiryDate: '2030-06-01' }, state([batch()]), 'UPDATE', '2029-01-01');
    expect(d).toMatchObject({ kind: 'reject' });
  });
});

describe('import dates', () => {
  it('uses one date order', () => {
    expect(normalizeDateString('01/02/2029')).toBe('2029-02-01');
    expect(normalizeDateString('01/02/2029', 'MDY')).toBe('2029-01-02');
    expect(normalizeDateString('01/25/2029')).toBe('01/25/2029');
    expect(normalizeDateString('45658')).toBe('2025-01-01');
  });

  it('writes Excel date cells as ISO dates', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'xlsx-'));
    try {
      const sheet = utils.aoa_to_sheet([['SKU', 'Expiry Date', 'Cost Price'], ['A', 0, 12.5]]);
      sheet.B2 = { t: 'n', v: 47150, z: 'm/d/yy' };
      const book = utils.book_new();
      utils.book_append_sheet(book, sheet, 'S');
      const file = path.join(dir, 'in.xlsx');
      writeFileSync(file, write(book, { type: 'buffer', bookType: 'xlsx' }));
      const out = readFileSync(convertExcelToCsvIfNeeded(file, 'in.xlsx'), 'utf8');
      expect(out).toContain('A,2029-02-01,12.5');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
