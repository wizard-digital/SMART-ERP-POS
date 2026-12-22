/**
 * Regression: never bind invalid goods_receipt_status enum labels (PG 22P02).
 * Enum SSOT: DRAFT | COMPLETED | CANCELLED (shared/sql/001_initial_schema.sql).
 *
 * npm test -- --runInBand src/modules/purchase-orders/purchaseOrderGrStatusEnum.evidence.test.ts
 */
import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));

describe('PO update vs goods_receipt_status enum', () => {
  it('getPOSupplierChangeBlocker does not use FINALIZED (invalid enum label)', () => {
    const src = readFileSync(path.join(dir, 'purchaseOrderRepository.ts'), 'utf8');
    expect(src).not.toMatch(/status\s+IN\s*\([^)]*FINALIZED/);
    // The blocker decides "already received" from net received quantity (receipts minus
    // reversals), not from a goods_receipts status filter — so no enum label is bound at all.
    const blockerSlice = src.slice(
      src.indexOf('getPOSupplierChangeBlocker'),
      src.indexOf('updatePOHeader'),
    );
    expect(blockerSlice).toContain('poItemNetReceivedQuantitySql');
    expect(blockerSlice).not.toMatch(/FINALIZED/);
  });

  it('schema enum does not include FINALIZED', () => {
    const schema = readFileSync(
      path.resolve(dir, '../../../../shared/sql/001_initial_schema.sql'),
      'utf8',
    );
    expect(schema).toMatch(
      /CREATE TYPE goods_receipt_status AS ENUM \('DRAFT', 'COMPLETED', 'CANCELLED'\)/,
    );
    expect(schema).not.toMatch(/goods_receipt_status AS ENUM \([^)]*FINALIZED/);
  });
});
