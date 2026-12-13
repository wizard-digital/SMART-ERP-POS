/**
 * Integrity lock: mismatch, duplicates, drift, illegal transitions.
 * Does not claim universal OCR accuracy.
 */
import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import {
  applyDocIntelligenceStatus,
  createInitialDocIntelligenceState,
  normalizeBusinessDocKey,
} from '../../../../shared/domain/documentIntelligenceSsot.js';
import {
  matchDocIntelligenceLine,
  matchDocIntelligenceSupplier,
} from '../../../../shared/domain/documentIntelligenceMatchingSsot.js';
import {
  fuzzySupplierNameNeverAutoSelects,
  illegalStatusJump,
  matchMustNotAutoPickSimilarDescriptions,
  physicalAndBusinessDuplicatesAreDistinct,
  supplierCodeMustNotMatchForeignSku,
} from '../../../../shared/domain/documentIntelligenceIntegritySsot.js';

const here = dirname(fileURLToPath(import.meta.url));

describe('DocInt integrity — mismatch / duplicates / drift', () => {
  it('does not auto-select similar cooking-oil descriptions as the same product', () => {
    const result = matchMustNotAutoPickSimilarDescriptions('Cooking Oil 5L', [
      { productId: 'p-veg', sku: 'VEG-5', name: 'Vegetable Oil, 5 Litre' },
      { productId: 'p-sun', sku: 'SUN-5', name: 'Sunflower Oil 5000ml' },
      { productId: 'p-brand', sku: 'BRX-5', name: 'Brand X Cooking Oil — 5L' },
    ]);
    expect(result.localProductId).toBeNull();
    expect(result.status).toBe('AMBIGUOUS');
    expect(result.candidates.length).toBeGreaterThan(1);
  });

  it('does not treat a supplier product code as a local SKU (prevents cross-product mismatch)', () => {
    const result = supplierCodeMustNotMatchForeignSku({
      supplierProductCode: 'Pe2310m072',
      skuHitsForThatCode: [
        {
          productId: 'unrelated-sku',
          sku: 'Pe2310m072',
          barcode: null,
          name: 'Unrelated SKU collision',
          isActive: true,
        },
      ],
    });
    expect(result.localProductId).toBeNull();
    expect(result.status).not.toMatch(/^MATCHED_/);
  });

  it('matching service source does not pass supplierProductCode as sku', () => {
    const src = readFileSync(join(here, 'documentIntelligenceMatchingService.ts'), 'utf8');
    expect(src).toMatch(/sku:\s*line\.sku/);
    expect(src).not.toMatch(/sku:\s*line\.supplierProductCode/);
    expect(src).toMatch(/bySku\(pool,\s*line\.sku\)/);
    expect(src).not.toMatch(/bySku\(pool,\s*line\.supplierProductCode\)/);
  });

  it('ambiguous barcode never auto-picks a product', () => {
    const result = matchDocIntelligenceLine({
      sourceLineNumber: 1,
      barcode: '590123',
      mappingProduct: null,
      barcodeMatches: [
        {
          productId: 'a',
          sku: 'A',
          barcode: '590123',
          name: 'Soap A',
          isActive: true,
        },
        {
          productId: 'b',
          sku: 'B',
          barcode: '590123',
          name: 'Soap B',
          isActive: true,
        },
      ],
      skuMatches: [],
      supplierCodeMatches: [],
      descriptionCandidates: [],
    });
    expect(result.localProductId).toBeNull();
    expect(result.status).toBe('AMBIGUOUS');
  });

  it('fuzzy supplier names never auto-select', () => {
    const r = fuzzySupplierNameNeverAutoSelects('Pharmacure', [
      { supplierId: 's1', name: 'PHARMACURE COMPANY LIMITED' },
      { supplierId: 's2', name: 'Pharmacure Pharmacy Kampala' },
    ]);
    expect(r.supplierId).toBeNull();
    expect(r.status).toBe('AMBIGUOUS');
  });

  it('duplicate tax IDs never auto-select a supplier', () => {
    const r = matchDocIntelligenceSupplier({
      supplierName: 'Acme',
      taxId: 'TIN-1',
      exactNameMatches: [],
      taxIdMatches: [
        { supplierId: 's1', name: 'Acme', taxId: 'TIN-1', isActive: true },
        { supplierId: 's2', name: 'Acme East', taxId: 'TIN-1', isActive: true },
      ],
      fuzzyNameCandidates: [],
    });
    expect(r.supplierId).toBeNull();
    expect(r.status).toBe('AMBIGUOUS');
  });

  it('physical file duplicate is distinct from business-document duplicate', () => {
    const sameFile = physicalAndBusinessDuplicatesAreDistinct(
      'hash-aaa',
      'hash-aaa',
      { externalDocumentNumber: 'PP/SAL/014/26', supplierName: 'A', currency: 'UGX' },
      { externalDocumentNumber: 'OTHER', supplierName: 'B', currency: 'USD' },
    );
    expect(sameFile.sameFile).toBe(true);
    expect(sameFile.sameBusiness).toBe(false);

    const sameBiz = physicalAndBusinessDuplicatesAreDistinct(
      'hash-1',
      'hash-2',
      { externalDocumentNumber: 'PP/SAL/014/26', supplierId: 'sup-1', currency: 'UGX' },
      { externalDocumentNumber: 'pp/sal/014/26', supplierId: 'sup-1', currency: 'ugx' },
    );
    expect(sameBiz.sameFile).toBe(false);
    expect(sameBiz.sameBusiness).toBe(true);
    expect(
      normalizeBusinessDocKey({
        externalDocumentNumber: 'PP/SAL/014/26',
        supplierName: 'PHARMACURE',
        currency: 'UGX',
      }),
    ).not.toEqual(
      normalizeBusinessDocKey({
        externalDocumentNumber: 'PP/SAL/014/26',
        supplierName: 'OTHER CO',
        currency: 'UGX',
      }),
    );
  });

  it('status machine forbids EXTRACTED → COMMITTED and READY → EXTRACTED drift', () => {
    expect(illegalStatusJump('EXTRACTED', 'COMMITTED')).toBe(true);
    expect(illegalStatusJump('READY_FOR_ADAPTER', 'EXTRACTED')).toBe(true);
    expect(illegalStatusJump('CANCELLED', 'PROCESSING')).toBe(true);
    const state = createInitialDocIntelligenceState({
      contentHash: 'h',
      detectedMimeType: 'application/pdf',
      originalFilename: 'a.pdf',
    });
    expect(() => applyDocIntelligenceStatus(state, 'COMMITTED')).toThrow(/Invalid document-intelligence transition/);
  });

  it('663 unique index is one active mapping per supplier+code (not SPTX)', () => {
    const sql = readFileSync(
      join(here, '../../../../shared/sql/663_supplier_product_mappings.sql'),
      'utf8',
    );
    expect(sql).toMatch(/uq_supplier_product_mappings_active_code/);
    expect(sql).toMatch(/WHERE is_active = TRUE/);
    expect(sql).not.toMatch(/cross_tenant_product_mappings/);
  });
});
