/**
 * Document Intelligence product/supplier matching SSOT (Increment 2).
 *
 * Pure rules — no I/O. Never silently selects ambiguous products.
 * Reuses identifier/UoM helpers from cross-tenant-transfer without using SPTX mappings.
 *
 * Matching is second: commercial extraction (qty, document UoM, unit cost, line total)
 * lives on extraction lines and must never be discarded or zeroed when match is MISSING.
 * See documentIntelligenceCommercialSsot.ts.
 */
import { normalizeIdentifier, uomNamesCompatible } from '../cross-tenant-transfer/rules.js';

export { normalizeIdentifier, uomNamesCompatible };

export const DOC_LINE_MATCH_STATUSES = [
  'MATCHED_BARCODE',
  'MATCHED_SKU',
  'MATCHED_SUPPLIER_CODE',
  'MATCHED_MAPPING',
  'MATCHED_DESCRIPTION',
  'MATCHED_MANUAL',
  'AMBIGUOUS',
  'UOM_INCOMPATIBLE',
  'MISSING',
  'SKIPPED',
  'UNRESOLVED',
] as const;

export type DocLineMatchStatus = (typeof DOC_LINE_MATCH_STATUSES)[number];

export const DOC_SUPPLIER_MATCH_STATUSES = [
  'MATCHED_EXACT_NAME',
  'MATCHED_TAX_ID',
  'MATCHED_MANUAL',
  'AMBIGUOUS',
  'MISSING',
  'UNRESOLVED',
] as const;

export type DocSupplierMatchStatus = (typeof DOC_SUPPLIER_MATCH_STATUSES)[number];

export type DocMatchOn =
  | 'BARCODE'
  | 'SKU'
  | 'SUPPLIER_CODE'
  | 'MAPPING'
  | 'DESCRIPTION'
  | 'MANUAL'
  | 'TAX_ID'
  | 'NAME';

export interface DocCatalogueCandidate {
  productId: string;
  sku: string;
  barcode: string | null;
  name: string;
  baseUomName: string | null;
  isActive: boolean;
  purchaseUomName?: string | null;
  /** Catalogue track-expiry flag — used to auto-apply document expiry on draft GR / review. */
  trackExpiry?: boolean;
  score?: number;
}

export interface DocSupplierCandidate {
  supplierId: string;
  name: string;
  supplierNumber?: string | null;
  taxId?: string | null;
  isActive: boolean;
  score?: number;
}

export interface DocLineMatchInput {
  sourceLineNumber: number;
  barcode?: string | null;
  sku?: string | null;
  supplierProductCode?: string | null;
  description?: string | null;
  brand?: string | null;
  packSize?: string | null;
  uom?: string | null;
  /** Approved mapping for (supplierId, supplierProductCode) if any. */
  mappingProduct: DocCatalogueCandidate | null;
  barcodeMatches: DocCatalogueCandidate[];
  skuMatches: DocCatalogueCandidate[];
  supplierCodeMatches: DocCatalogueCandidate[];
  descriptionCandidates: DocCatalogueCandidate[];
}

export interface DocLineMatchResult {
  sourceLineNumber: number;
  status: DocLineMatchStatus;
  localProductId: string | null;
  matchedOn: DocMatchOn | null;
  candidates: Array<DocCatalogueCandidate & { matchedOn: DocMatchOn }>;
  reason: string | null;
  uomCompatible: boolean | null;
  selectedPurchaseUomId?: string | null;
  /** Current catalogue suggestions for review; computed on read without changing saved matches. */
  suggestions?: Array<DocCatalogueCandidate & { matchedOn: DocMatchOn }>;
}

export interface DocSupplierMatchInput {
  supplierName?: string | null;
  taxId?: string | null;
  exactNameMatches: DocSupplierCandidate[];
  taxIdMatches: DocSupplierCandidate[];
  fuzzyNameCandidates: DocSupplierCandidate[];
}

export interface DocSupplierMatchResult {
  status: DocSupplierMatchStatus;
  supplierId: string | null;
  matchedOn: DocMatchOn | null;
  candidates: Array<DocSupplierCandidate & { matchedOn: DocMatchOn }>;
  reason: string | null;
}

export interface DocIntelligenceMatchingState {
  matchedAt: string;
  supplier: DocSupplierMatchResult | null;
  lines: DocLineMatchResult[];
}

function activeOnly(rows: DocCatalogueCandidate[]): DocCatalogueCandidate[] {
  return rows.filter((r) => r.isActive);
}

function withOn(
  c: DocCatalogueCandidate,
  matchedOn: DocMatchOn,
): DocCatalogueCandidate & { matchedOn: DocMatchOn } {
  return { ...c, matchedOn };
}

function uniqueHit(
  hits: DocCatalogueCandidate[],
  lineUom: string | null | undefined,
  matchedOn: DocMatchOn,
  label: string,
): DocLineMatchResult | null {
  if (hits.length === 1) {
    const hit = hits[0];
    const lineHasUom = Boolean(normalizeIdentifier(lineUom));
    const productHasUom = Boolean(hit.baseUomName || hit.purchaseUomName);
    const ok =
      !lineHasUom ||
      !productHasUom ||
      uomNamesCompatible(lineUom, hit.baseUomName) ||
      (hit.purchaseUomName
        ? uomNamesCompatible(lineUom, hit.purchaseUomName)
        : false);
    if (!ok) {
      return {
        sourceLineNumber: 0,
        status: 'UOM_INCOMPATIBLE',
        localProductId: null,
        matchedOn,
        candidates: [withOn(hit, matchedOn)],
        reason: `Extracted UoM "${lineUom}" incompatible with product UoM`,
        uomCompatible: false,
      };
    }
    return {
      sourceLineNumber: 0,
      status:
        matchedOn === 'BARCODE'
          ? 'MATCHED_BARCODE'
          : matchedOn === 'SKU'
            ? 'MATCHED_SKU'
            : matchedOn === 'SUPPLIER_CODE'
              ? 'MATCHED_SUPPLIER_CODE'
              : 'MATCHED_MAPPING',
      localProductId: hit.productId,
      matchedOn,
      candidates: [withOn(hit, matchedOn)],
      reason: null,
      uomCompatible: true,
    };
  }
  if (hits.length > 1) {
    return {
      sourceLineNumber: 0,
      status: 'AMBIGUOUS',
      localProductId: null,
      matchedOn: null,
      candidates: hits.slice(0, 10).map((c) => withOn(c, matchedOn)),
      reason: `${label} matches ${hits.length} products — human selection required`,
      uomCompatible: null,
    };
  }
  return null;
}

/**
 * Match priority (ordinary supplier documents):
 * 1. Approved supplier-product mapping (supplier-scoped)
 * 2. Exact unique barcode
 * 3. Exact unique SKU
 * 4. Exact unique supplier product code (within supplier context hits)
 * 5. Description/brand/pack similarity → candidates only (never auto-select)
 */
export function matchDocIntelligenceLine(input: DocLineMatchInput): DocLineMatchResult {
  const base = { sourceLineNumber: input.sourceLineNumber };

  if (input.mappingProduct) {
    if (!input.mappingProduct.isActive) {
      return {
        ...base,
        status: 'UNRESOLVED',
        localProductId: null,
        matchedOn: 'MAPPING',
        candidates: [withOn(input.mappingProduct, 'MAPPING')],
        reason: 'Mapped product is inactive',
        uomCompatible: null,
      };
    }
    const mapped = uniqueHit([input.mappingProduct], input.uom, 'MAPPING', 'Mapping');
    if (mapped) return { ...mapped, sourceLineNumber: input.sourceLineNumber };
  }

  const barcodeHits = normalizeIdentifier(input.barcode) ? activeOnly(input.barcodeMatches) : [];
  const barcodeResult = uniqueHit(barcodeHits, input.uom, 'BARCODE', `Barcode "${input.barcode}"`);
  if (barcodeResult) return { ...barcodeResult, sourceLineNumber: input.sourceLineNumber };

  const skuHits = normalizeIdentifier(input.sku) ? activeOnly(input.skuMatches) : [];
  const skuResult = uniqueHit(skuHits, input.uom, 'SKU', `SKU "${input.sku}"`);
  if (skuResult) return { ...skuResult, sourceLineNumber: input.sourceLineNumber };

  const codeHits = normalizeIdentifier(input.supplierProductCode)
    ? activeOnly(input.supplierCodeMatches)
    : [];
  const codeResult = uniqueHit(
    codeHits,
    input.uom,
    'SUPPLIER_CODE',
    `Supplier code "${input.supplierProductCode}"`,
  );
  if (codeResult) return { ...codeResult, sourceLineNumber: input.sourceLineNumber };

  const desc = activeOnly(input.descriptionCandidates).slice(0, 10);
  if (desc.length > 0) {
    return {
      ...base,
      status: 'AMBIGUOUS',
      localProductId: null,
      matchedOn: null,
      candidates: desc.map((c) => withOn(c, 'DESCRIPTION')),
      reason: 'Description similarity produced candidates only — no automatic selection',
      uomCompatible: null,
    };
  }

  const hasIdentity =
    normalizeIdentifier(input.barcode) ||
    normalizeIdentifier(input.sku) ||
    normalizeIdentifier(input.supplierProductCode) ||
    normalizeIdentifier(input.description);

  if (!hasIdentity) {
    return {
      ...base,
      status: 'UNRESOLVED',
      localProductId: null,
      matchedOn: null,
      candidates: [],
      reason: 'Line has no barcode, SKU, supplier code, or description',
      uomCompatible: null,
    };
  }

  return {
    ...base,
    status: 'MISSING',
    localProductId: null,
    matchedOn: null,
    candidates: [],
    reason: 'No catalogue match — map existing product or create via product service later',
    uomCompatible: null,
  };
}

export function isAutoResolvedLineMatch(status: DocLineMatchStatus): boolean {
  return (
    status === 'MATCHED_BARCODE' ||
    status === 'MATCHED_SKU' ||
    status === 'MATCHED_SUPPLIER_CODE' ||
    status === 'MATCHED_MAPPING' ||
    status === 'MATCHED_DESCRIPTION' ||
    status === 'MATCHED_MANUAL'
  );
}

export function matchDocIntelligenceSupplier(input: DocSupplierMatchInput): DocSupplierMatchResult {
  const activeTax = input.taxIdMatches.filter((s) => s.isActive);
  if (normalizeIdentifier(input.taxId) && activeTax.length === 1) {
    return {
      status: 'MATCHED_TAX_ID',
      supplierId: activeTax[0].supplierId,
      matchedOn: 'TAX_ID',
      candidates: [{ ...activeTax[0], matchedOn: 'TAX_ID' }],
      reason: null,
    };
  }
  if (activeTax.length > 1) {
    return {
      status: 'AMBIGUOUS',
      supplierId: null,
      matchedOn: null,
      candidates: activeTax.slice(0, 10).map((s) => ({ ...s, matchedOn: 'TAX_ID' })),
      reason: `Tax ID matches ${activeTax.length} suppliers`,
    };
  }

  const activeName = input.exactNameMatches.filter((s) => s.isActive);
  if (normalizeIdentifier(input.supplierName) && activeName.length === 1) {
    return {
      status: 'MATCHED_EXACT_NAME',
      supplierId: activeName[0].supplierId,
      matchedOn: 'NAME',
      candidates: [{ ...activeName[0], matchedOn: 'NAME' }],
      reason: null,
    };
  }
  if (activeName.length > 1) {
    return {
      status: 'AMBIGUOUS',
      supplierId: null,
      matchedOn: null,
      candidates: activeName.slice(0, 10).map((s) => ({ ...s, matchedOn: 'NAME' })),
      reason: `Supplier name matches ${activeName.length} suppliers`,
    };
  }

  const fuzzy = input.fuzzyNameCandidates.filter((s) => s.isActive).slice(0, 10);
  if (fuzzy.length > 0) {
    return {
      status: 'AMBIGUOUS',
      supplierId: null,
      matchedOn: null,
      candidates: fuzzy.map((s) => ({ ...s, matchedOn: 'NAME' })),
      reason: 'Fuzzy supplier name candidates only — human selection required',
    };
  }

  if (!normalizeIdentifier(input.supplierName) && !normalizeIdentifier(input.taxId)) {
    return {
      status: 'UNRESOLVED',
      supplierId: null,
      matchedOn: null,
      candidates: [],
      reason: 'No supplier name or tax id extracted',
    };
  }

  return {
    status: 'MISSING',
    supplierId: null,
    matchedOn: null,
    candidates: [],
    reason: 'Supplier not found in master data',
  };
}

/** Simple token overlap score for description candidates (0..1). */
export function descriptionSimilarityScore(
  query: string | null | undefined,
  candidateName: string,
  brand?: string | null,
  packSize?: string | null,
): number {
  const q = `${query ?? ''} ${brand ?? ''} ${packSize ?? ''}`.toLowerCase();
  const tokens = q.split(/[^a-z0-9]+/).filter((t) => t.length > 1);
  if (!tokens.length) return 0;
  const name = candidateName.toLowerCase();
  let hits = 0;
  for (const t of tokens) {
    if (name.includes(t)) hits += 1;
  }
  return hits / tokens.length;
}

export function needsMatchingReview(matching: DocIntelligenceMatchingState | null | undefined): boolean {
  if (!matching) return true;
  if (!matching.supplier || matching.supplier.status === 'AMBIGUOUS' || matching.supplier.status === 'MISSING' || matching.supplier.status === 'UNRESOLVED') {
    return true;
  }
  return matching.lines.some((l) => !isAutoResolvedLineMatch(l.status) && l.status !== 'SKIPPED');
}
