import type { Pool } from 'pg';
import {
  descriptionSimilarityScore,
  isAutoResolvedLineMatch,
  matchDocIntelligenceLine,
  matchDocIntelligenceSupplier,
  needsMatchingReview,
} from '../../../../shared/domain/documentIntelligenceMatchingSsot.js';
import { runDocumentMatching, truncatedPrintedCodePrefix } from './documentIntelligenceMatchingService.js';

const cand = (
  id: string,
  opts?: Partial<{ sku: string; barcode: string; name: string; baseUomName: string; isActive: boolean }>,
) => ({
  productId: id,
  sku: opts?.sku ?? id,
  barcode: opts?.barcode ?? null,
  name: opts?.name ?? `Product ${id}`,
  baseUomName: opts?.baseUomName ?? 'EACH',
  isActive: opts?.isActive ?? true,
});

describe('documentIntelligenceMatchingSsot', () => {
  it('prefers approved mapping over barcode/sku', () => {
    const result = matchDocIntelligenceLine({
      sourceLineNumber: 1,
      barcode: '111',
      sku: 'SKU1',
      supplierProductCode: 'SUP-1',
      uom: 'EACH',
      mappingProduct: cand('mapped'),
      barcodeMatches: [cand('b', { barcode: '111' })],
      skuMatches: [cand('s')],
      supplierCodeMatches: [],
      descriptionCandidates: [],
    });
    expect(result.status).toBe('MATCHED_MAPPING');
    expect(result.localProductId).toBe('mapped');
  });

  it('auto-selects unique barcode only', () => {
    const result = matchDocIntelligenceLine({
      sourceLineNumber: 1,
      barcode: '111',
      mappingProduct: null,
      barcodeMatches: [cand('b', { barcode: '111' })],
      skuMatches: [],
      supplierCodeMatches: [],
      descriptionCandidates: [],
    });
    expect(result.status).toBe('MATCHED_BARCODE');
    expect(isAutoResolvedLineMatch(result.status)).toBe(true);
  });

  it('never auto-selects ambiguous barcode', () => {
    const result = matchDocIntelligenceLine({
      sourceLineNumber: 1,
      barcode: '111',
      mappingProduct: null,
      barcodeMatches: [cand('b1'), cand('b2')],
      skuMatches: [],
      supplierCodeMatches: [],
      descriptionCandidates: [],
    });
    expect(result.status).toBe('AMBIGUOUS');
    expect(result.localProductId).toBeNull();
    expect(result.candidates).toHaveLength(2);
  });

  it('description similarity yields candidates only', () => {
    const result = matchDocIntelligenceLine({
      sourceLineNumber: 1,
      description: 'Blue Widget Pack',
      mappingProduct: null,
      barcodeMatches: [],
      skuMatches: [],
      supplierCodeMatches: [],
      descriptionCandidates: [cand('d1', { name: 'Blue Widget' })],
    });
    expect(result.status).toBe('AMBIGUOUS');
    expect(result.localProductId).toBeNull();
    expect(result.reason).toMatch(/candidates only/i);
  });

  it('flags UoM incompatible unique barcode', () => {
    const result = matchDocIntelligenceLine({
      sourceLineNumber: 1,
      barcode: '111',
      uom: 'KG',
      mappingProduct: null,
      barcodeMatches: [cand('b', { baseUomName: 'EACH' })],
      skuMatches: [],
      supplierCodeMatches: [],
      descriptionCandidates: [],
    });
    expect(result.status).toBe('UOM_INCOMPATIBLE');
    expect(result.localProductId).toBeNull();
  });

  it('matches supplier by unique tax id', () => {
    const result = matchDocIntelligenceSupplier({
      supplierName: 'Acme',
      taxId: 'TIN-1',
      exactNameMatches: [],
      taxIdMatches: [
        { supplierId: 's1', name: 'Acme Ltd', taxId: 'TIN-1', isActive: true },
      ],
      fuzzyNameCandidates: [],
    });
    expect(result.status).toBe('MATCHED_TAX_ID');
    expect(result.supplierId).toBe('s1');
  });

  it('scores description similarity and needs review helper', () => {
    expect(descriptionSimilarityScore('blue widget', 'Blue Widget Box')).toBeGreaterThan(0.5);
    expect(
      needsMatchingReview({
        matchedAt: new Date().toISOString(),
        supplier: {
          status: 'MATCHED_EXACT_NAME',
          supplierId: 's1',
          matchedOn: 'NAME',
          candidates: [],
          reason: null,
        },
        lines: [
          {
            sourceLineNumber: 1,
            status: 'MISSING',
            localProductId: null,
            matchedOn: null,
            candidates: [],
            reason: 'x',
            uomCompatible: null,
          },
        ],
      }),
    ).toBe(true);
  });

  it('ignores truncated ERP family labels that cannot identify a SKU', () => {
    expect(truncatedPrintedCodePrefix('SKU…', true)).toBe('');
    expect(truncatedPrintedCodePrefix('PRD…', true)).toBe('');
    expect(truncatedPrintedCodePrefix('SKU...', true)).toBe('');
    expect(truncatedPrintedCodePrefix('270…', true)).toBe('270');
    expect(truncatedPrintedCodePrefix('PRD-MR…', true)).toBe('prd-mr');
    expect(truncatedPrintedCodePrefix('2702', false)).toBe('');
  });

  it('auto-selects a unique exact ERP invoice name when the printed code is only SKU…', async () => {
    const flucap = {
      product_id: '3b50427c-5ab7-4944-8ef0-d9830bc3fa3e',
      sku: '2702',
      barcode: null,
      name: 'Flucap caps',
      is_active: true,
      track_expiry: true,
      base_uom_name: 'EA',
      purchase_uom_name: null,
    };
    const pool = {
      query: async (sql: string, params: unknown[] = []) => {
        if (sql.includes('FROM suppliers')) return { rows: [] };
        if (sql.includes('regexp_replace') && String(params[0]).toLowerCase() === 'flucap caps') return { rows: [flucap] };
        if (sql.includes('FROM products p') && sql.includes('ORDER BY p.id') && !params.length) return { rows: [flucap] };
        return { rows: [] };
      },
    } as unknown as Pool;
    const result = await runDocumentMatching(pool, { supplierName: 'MEDSELECT PHARMACY LTD' } as never, [
      {
        sourceLineNumber: 1,
        description: 'Flucap caps',
        quantity: 10,
        uom: 'PIECE',
        raw: { layout: 'app-invoice', printedCode: 'SKU…', printedCodeTruncated: true },
      },
    ] as never);
    expect(result.lines[0]).toMatchObject({
      status: 'MATCHED_DESCRIPTION',
      localProductId: flucap.product_id,
      matchedOn: 'DESCRIPTION',
    });
  });
});
