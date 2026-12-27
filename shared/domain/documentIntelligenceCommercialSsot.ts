/**
 * Document Intelligence — commercial line SSOT (extract first, match second).
 *
 * Catalogue matching must never discard or zero-out supplier document values.
 * Document unit cost is source-document purchase cost — not ERP carrying cost
 * or selling price. Inventory valuation remains goods receipt / costing services.
 */
import Decimal from 'decimal.js';
import { normalizeIdentifier, uomNamesCompatible } from '../cross-tenant-transfer/rules.js';
import { docIntLineAmountReconciles, type DocIntelligenceExtractedLine } from './documentIntelligenceSsot.js';
import type { DocLineMatchResult } from './documentIntelligenceMatchingSsot.js';

/** Recognized document UoM families (open-ended — unknown text is still preserved). */
export const DOC_UOM_FAMILY_ALIASES: Record<string, string> = {
  ea: 'each',
  each: 'each',
  unit: 'each',
  units: 'each',
  pc: 'each',
  pcs: 'each',
  piece: 'each',
  pieces: 'each',
  box: 'box',
  bx: 'box',
  pack: 'pack',
  pk: 'pack',
  pkt: 'pack',
  packet: 'pack',
  carton: 'carton',
  ctn: 'carton',
  case: 'case',
  bottle: 'bottle',
  btl: 'bottle',
  vial: 'vial',
  amp: 'ampoule',
  ampoule: 'ampoule',
  ampul: 'ampoule',
  strip: 'strip',
  pair: 'pair',
  kg: 'kg',
  kgs: 'kg',
  kilogram: 'kg',
  kilograms: 'kg',
  g: 'g',
  gram: 'g',
  grams: 'g',
  mg: 'mg',
  milligram: 'mg',
  milligrams: 'mg',
  l: 'l',
  lt: 'l',
  ltr: 'l',
  litre: 'l',
  liter: 'l',
  litres: 'l',
  liters: 'l',
  ml: 'ml',
  millilitre: 'ml',
  milliliter: 'ml',
  roll: 'roll',
  set: 'set',
  dozen: 'dozen',
  doz: 'dozen',
};

export type DocErpUomOption = {
  id: string;
  name: string;
  symbol?: string | null;
};

export type DocUomResolution = {
  /** Exact text from the document (never invented). */
  original: string | null;
  /** Canonical family key when recognized; null if unknown terminology. */
  family: string | null;
  /** Existing ERP UoM id when uniquely resolved — never synthetic. */
  resolvedId: string | null;
  resolvedLabel: string | null;
  unresolved: boolean;
};

export type DocLineAmountDiscrepancy = {
  expectedLineTotal: number;
  documentLineTotal: number;
  delta: number;
};

export type DocLineCommercialSnapshot = {
  sourceLineNumber: number;
  description: string | null;
  supplierProductCode: string | null;
  manufacturerCode: string | null;
  barcode: string | null;
  packSize: string | null;
  quantity: number | null;
  /** Original document UoM text. */
  documentUom: string | null;
  /** Document unit cost / unit price (purchase side of the document). */
  unitCost: number | null;
  discount: number | null;
  taxRate: number | null;
  taxAmount: number | null;
  lineTotal: number | null;
  hasBatchOrExpiry: boolean;
  hasCommercialData: boolean;
  amountDiscrepancy: DocLineAmountDiscrepancy | null;
};

function asTrimmed(value: unknown): string | null {
  if (value == null) return null;
  const s = String(value).trim();
  return s.length ? s : null;
}

function asFiniteNumber(value: unknown): number | null {
  if (value == null || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

export function documentUomFamily(original: string | null | undefined): string | null {
  const key = normalizeIdentifier(original);
  if (!key) return null;
  return DOC_UOM_FAMILY_ALIASES[key] ?? null;
}

/**
 * Resolve document UoM against existing ERP UoM master rows only.
 * Never invents an id. Never assumes pack conversions.
 */
export function resolveDocumentUomAgainstErp(
  original: string | null | undefined,
  erpUoms: readonly DocErpUomOption[],
): DocUomResolution {
  const text = asTrimmed(original);
  if (!text) {
    return {
      original: null,
      family: null,
      resolvedId: null,
      resolvedLabel: null,
      unresolved: false,
    };
  }
  const family = documentUomFamily(text);
  const hits = erpUoms.filter((u) => {
    if (uomNamesCompatible(text, u.symbol) || uomNamesCompatible(text, u.name)) return true;
    if (family && (documentUomFamily(u.symbol) === family || documentUomFamily(u.name) === family)) {
      return true;
    }
    return false;
  });
  if (hits.length === 1) {
    const hit = hits[0];
    return {
      original: text,
      family,
      resolvedId: hit.id,
      resolvedLabel: hit.symbol || hit.name,
      unresolved: false,
    };
  }
  return {
    original: text,
    family,
    resolvedId: null,
    resolvedLabel: null,
    unresolved: true,
  };
}

/**
 * qty × unitCost − discount vs lineTotal, shown when the line does not reconcile under the same
 * rule that blocks Ready (`docIntLineAmountReconciles`). Null when it does or data is missing.
 */
export function documentLineAmountDiscrepancy(input: {
  quantity?: number | null;
  unitCost?: number | null;
  discount?: number | null;
  taxAmount?: number | null;
  taxRate?: number | null;
  lineTotal?: number | null;
}): DocLineAmountDiscrepancy | null {
  const qty = asFiniteNumber(input.quantity);
  const unitCost = asFiniteNumber(input.unitCost);
  const lineTotal = asFiniteNumber(input.lineTotal);
  if (qty == null || unitCost == null || lineTotal == null) return null;
  const discount = asFiniteNumber(input.discount) ?? 0;
  const reconciles = docIntLineAmountReconciles({
    quantity: qty,
    unitPrice: unitCost,
    lineTotal,
    discount,
    taxAmount: asFiniteNumber(input.taxAmount),
    taxRate: asFiniteNumber(input.taxRate),
  });
  if (reconciles) return null;
  const expected = new Decimal(qty).mul(unitCost).minus(discount);
  const documented = new Decimal(lineTotal);
  const delta = documented.minus(expected);
  return {
    expectedLineTotal: expected.toNumber(),
    documentLineTotal: documented.toNumber(),
    delta: delta.toNumber(),
  };
}

/**
 * Commercial snapshot from extraction only — independent of catalogue match status.
 */
export function documentLineCommercialSnapshot(
  line: Partial<DocIntelligenceExtractedLine> | null | undefined,
): DocLineCommercialSnapshot {
  const sourceLineNumber = Number(line?.sourceLineNumber) || 0;
  const description = asTrimmed(line?.description);
  const supplierProductCode = asTrimmed(line?.supplierProductCode);
  const manufacturerCode = asTrimmed(
    (line as { manufacturerCode?: string | null } | null | undefined)?.manufacturerCode ??
      line?.raw?.manufacturerCode ??
      line?.raw?.manufacturer_code,
  );
  const barcode = asTrimmed(line?.barcode);
  const packSize = asTrimmed(line?.packSize);
  const quantity = asFiniteNumber(line?.quantity);
  const documentUom = asTrimmed(line?.uom);
  const unitCost = asFiniteNumber(line?.unitPrice);
  const discount = asFiniteNumber(line?.discount);
  const taxRate = asFiniteNumber(
    (line as { taxRate?: number | null } | null | undefined)?.taxRate ?? line?.raw?.taxRate,
  );
  const taxAmount = asFiniteNumber(line?.taxAmount);
  const lineTotal = asFiniteNumber(line?.lineTotal);
  const lots = line?.proposedLots ?? [];
  const hasBatchOrExpiry = lots.some(
    (l) => asTrimmed(l.batchNumber) || asTrimmed(l.expiryDate) || asTrimmed(l.originalExpiryText),
  );
  const hasCommercialData = Boolean(
    description ||
      supplierProductCode ||
      barcode ||
      quantity != null ||
      documentUom ||
      unitCost != null ||
      lineTotal != null ||
      packSize ||
      hasBatchOrExpiry,
  );
  return {
    sourceLineNumber,
    description,
    supplierProductCode,
    manufacturerCode,
    barcode,
    packSize,
    quantity,
    documentUom,
    unitCost,
    discount,
    taxRate,
    taxAmount,
    lineTotal,
    hasBatchOrExpiry,
    hasCommercialData,
    amountDiscrepancy: documentLineAmountDiscrepancy({
      quantity,
      unitCost,
      discount,
      taxAmount,
      taxRate,
      lineTotal,
    }),
  };
}

/**
 * Matching must not strip commercial extraction. Every extracted line remains present
 * with its document values regardless of MISSING / AMBIGUOUS / UOM_INCOMPATIBLE.
 */
export function extractionPreservedAfterMatch(input: {
  extractionLines: readonly DocIntelligenceExtractedLine[];
  matchLines: readonly DocLineMatchResult[];
}): { ok: boolean; reason: string | null } {
  for (const ext of input.extractionLines) {
    const snap = documentLineCommercialSnapshot(ext);
    if (!snap.hasCommercialData && !asTrimmed(ext.description) && ext.quantity == null) {
      // Empty OCR noise line — still must not be deleted by matching.
    }
    const match = input.matchLines.find((m) => m.sourceLineNumber === ext.sourceLineNumber);
    if (!match) {
      return {
        ok: false,
        reason: `Match result missing for extracted line ${ext.sourceLineNumber}`,
      };
    }
    // Commercial fields live on extraction — verify snapshot still readable after match.
    if (
      asTrimmed(ext.uom) &&
      documentLineCommercialSnapshot(ext).documentUom !== asTrimmed(ext.uom)
    ) {
      return { ok: false, reason: `Document UoM altered for line ${ext.sourceLineNumber}` };
    }
    if (
      asFiniteNumber(ext.unitPrice) != null &&
      documentLineCommercialSnapshot(ext).unitCost !== asFiniteNumber(ext.unitPrice)
    ) {
      return { ok: false, reason: `Document unit cost altered for line ${ext.sourceLineNumber}` };
    }
  }
  return { ok: true, reason: null };
}

/**
 * Draft GR / adapter unit cost — document extract first, never catalogue sell/cost.
 * Falls back to PO unit cost only when the document line has no usable unit price.
 */
export function resolveDocumentUnitCostForDraftGr(input: {
  documentUnitPrice: number | null | undefined;
  poUnitCost: number | null | undefined;
}): { unitCost: number; source: 'DOCUMENT' | 'PO' } {
  const doc = asFiniteNumber(input.documentUnitPrice);
  if (doc != null && doc >= 0) {
    return { unitCost: doc, source: 'DOCUMENT' };
  }
  const po = asFiniteNumber(input.poUnitCost);
  return { unitCost: po != null && po >= 0 ? po : 0, source: 'PO' };
}

/** Seed received qty from supplier invoice / DN / GRN / packing list extracts. */
export function shouldSeedReceivedQuantityFromDocument(
  classification: string | null | undefined,
): boolean {
  return (
    classification === 'GOODS_RECEIPT_DOCUMENT' ||
    classification === 'DELIVERY_NOTE' ||
    classification === 'PACKING_LIST' ||
    classification === 'SUPPLIER_TAX_INVOICE' ||
    classification === 'COMMERCIAL_INVOICE'
  );
}

/** Prefill payload for existing QuickCreateProductModal — never invents UoM ids. */
export function productCreatePrefillFromDocumentLine(
  line: Partial<DocIntelligenceExtractedLine> | null | undefined,
): {
  suggestedName?: string;
  suggestedDescription?: string;
  suggestedBarcode?: string;
  suggestedSupplierProductCode?: string;
  suggestedCostPrice?: string;
  suggestedPurchaseUomSymbol?: string;
  /** Tick track-expiry when the document already carries an expiry signal. */
  suggestedTrackExpiry?: boolean;
} {
  const snap = documentLineCommercialSnapshot(line);
  const descParts = [snap.description, snap.packSize ? `Pack: ${snap.packSize}` : null].filter(
    Boolean,
  );
  const hasExpiry = (line?.proposedLots ?? []).some(
    (l) =>
      asTrimmed(l.expiryDate) ||
      (l.operatorValues?.expiry !== undefined ? asTrimmed(l.operatorValues.expiry) : asTrimmed(l.originalExpiryText)),
  );
  return {
    suggestedName: snap.description ?? undefined,
    suggestedDescription: descParts.length ? descParts.join(' · ') : undefined,
    suggestedBarcode: snap.barcode ?? undefined,
    suggestedSupplierProductCode: snap.supplierProductCode ?? undefined,
    suggestedCostPrice: snap.unitCost != null ? String(snap.unitCost) : undefined,
    suggestedPurchaseUomSymbol: snap.documentUom ?? undefined,
    suggestedTrackExpiry: hasExpiry ? true : undefined,
  };
}
