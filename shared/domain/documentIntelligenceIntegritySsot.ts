/**
 * Integrity helpers for Document Intelligence: mismatch, duplicate keys, adapter claims.
 * Pure — no I/O.
 */
import {
  applyDocIntelligenceStatus,
  canTransitionDocIntelligenceStatus,
  normalizeBusinessDocKey,
  type DocIntelligenceState,
} from './documentIntelligenceSsot.js';
import {
  matchDocIntelligenceLine,
  matchDocIntelligenceSupplier,
  type DocCatalogueCandidate,
  type DocLineMatchResult,
} from './documentIntelligenceMatchingSsot.js';

export function physicalAndBusinessDuplicatesAreDistinct(
  contentHashA: string,
  contentHashB: string,
  businessA: Parameters<typeof normalizeBusinessDocKey>[0],
  businessB: Parameters<typeof normalizeBusinessDocKey>[0],
): { sameFile: boolean; sameBusiness: boolean } {
  const keyA = normalizeBusinessDocKey(businessA);
  const keyB = normalizeBusinessDocKey(businessB);
  return {
    sameFile: contentHashA === contentHashB && contentHashA.length > 0,
    sameBusiness: Boolean(keyA && keyB && keyA === keyB),
  };
}

/** Similar cooking-oil wordings must never collapse to one auto-selected product. */
export function matchMustNotAutoPickSimilarDescriptions(
  query: string,
  catalogue: Array<Pick<DocCatalogueCandidate, 'productId' | 'name' | 'sku'>>,
): DocLineMatchResult {
  const descriptionCandidates: DocCatalogueCandidate[] = catalogue.map((c) => ({
    productId: c.productId,
    sku: c.sku,
    barcode: null,
    name: c.name,
    baseUomName: 'L',
    purchaseUomName: 'L',
    isActive: true,
  }));
  return matchDocIntelligenceLine({
    sourceLineNumber: 1,
    description: query,
    mappingProduct: null,
    barcodeMatches: [],
    skuMatches: [],
    supplierCodeMatches: [],
    descriptionCandidates,
  });
}

/** Supplier product codes are supplier-scoped; they must not be treated as local SKUs. */
export function supplierCodeMustNotMatchForeignSku(input: {
  supplierProductCode: string;
  skuHitsForThatCode: DocCatalogueCandidate[];
}): DocLineMatchResult {
  return matchDocIntelligenceLine({
    sourceLineNumber: 1,
    supplierProductCode: input.supplierProductCode,
    sku: null,
    mappingProduct: null,
    barcodeMatches: [],
    skuMatches: [], // empty: caller must not pass supplier code into SKU lookup
    supplierCodeMatches: [],
    descriptionCandidates: [],
  });
}

export function fuzzySupplierNameNeverAutoSelects(
  name: string,
  candidates: Array<{ supplierId: string; name: string }>,
) {
  return matchDocIntelligenceSupplier({
    supplierName: name,
    taxId: null,
    exactNameMatches: [],
    taxIdMatches: [],
    fuzzyNameCandidates: candidates.map((c) => ({
      supplierId: c.supplierId,
      name: c.name,
      isActive: true,
    })),
  });
}

export function illegalStatusJump(
  from: DocIntelligenceState['status'],
  to: DocIntelligenceState['status'],
): boolean {
  return !canTransitionDocIntelligenceStatus(from, to);
}

export function applyStatusOrThrow(
  state: DocIntelligenceState,
  to: DocIntelligenceState['status'],
): DocIntelligenceState {
  return applyDocIntelligenceStatus(state, to);
}
