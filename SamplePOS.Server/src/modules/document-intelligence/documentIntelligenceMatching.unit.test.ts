import {
  descriptionSimilarityScore,
  isAutoResolvedLineMatch,
  matchDocIntelligenceLine,
  matchDocIntelligenceSupplier,
  needsMatchingReview,
} from '../../../../shared/domain/documentIntelligenceMatchingSsot.js';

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
});
