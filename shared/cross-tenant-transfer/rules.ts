/**
 * Pure business rules for cross-tenant transfer import — no I/O.
 */
import type {
  DiscrepancyType,
  ImportLine,
  ImportStatus,
  ImportSummary,
  MatchCandidate,
  ProductMatchStatus,
  SptxManifestLine,
} from './types.js';

export const QTY_TOLERANCE = 0.0001;

/** Local catalogue rows the matcher needs — tenant-scoped, loaded by the repository. */
export interface CatalogueCandidate {
  productId: string;
  sku: string;
  barcode: string | null;
  name: string;
  baseUomName: string | null;
  isActive: boolean;
}

export interface MatchInput {
  line: Pick<SptxManifestLine, 'senderProductId' | 'sku' | 'barcode' | 'name' | 'baseUom' | 'quantityBase' | 'conversionFactor'>;
  /** Approved, active mapping for (senderTenantId, senderProductId) if any. */
  mapping: CatalogueCandidate | null;
  barcodeMatches: CatalogueCandidate[];
  skuMatches: CatalogueCandidate[];
}

export interface MatchResult {
  status: ProductMatchStatus;
  localProductId: string | null;
  candidates: MatchCandidate[];
  reason: string | null;
}

export function normalizeIdentifier(value: string | null | undefined): string | null {
  const v = (value ?? '').trim().toLowerCase();
  return v.length > 0 ? v : null;
}

export function uomNamesCompatible(a: string | null | undefined, b: string | null | undefined): boolean {
  const na = normalizeIdentifier(a);
  const nb = normalizeIdentifier(b);
  if (!na || !nb) return true; // unknown on one side — not a proven conflict
  if (na === nb) return true;
  const aliases: Record<string, string> = {
    pcs: 'each', pc: 'each', piece: 'each', pieces: 'each', unit: 'each', units: 'each', ea: 'each', each: 'each',
    kg: 'kg', kgs: 'kg', kilogram: 'kg', kilograms: 'kg',
    g: 'g', gram: 'g', grams: 'g',
    l: 'l', ltr: 'l', litre: 'l', liter: 'l', litres: 'l', liters: 'l',
    ml: 'ml', millilitre: 'ml', milliliter: 'ml',
    m: 'm', metre: 'm', meter: 'm', metres: 'm', meters: 'm',
  };
  return (aliases[na] ?? na) === (aliases[nb] ?? nb);
}

function toCandidate(c: CatalogueCandidate, matchedOn: MatchCandidate['matchedOn']): MatchCandidate {
  return { productId: c.productId, sku: c.sku, barcode: c.barcode, name: c.name, baseUomName: c.baseUomName, matchedOn };
}

/**
 * Matching priority (tenant-scoped):
 *   1. approved sender→local mapping
 *   2. exact unique barcode
 *   3. exact unique SKU
 *   (4. explicit user mapping — handled by the resolution workflow)
 * Description/name similarity never establishes identity.
 */
export function matchImportLine(input: MatchInput): MatchResult {
  const { line } = input;
  if (!line.senderProductId || !line.sku?.trim() || !line.name?.trim()) {
    return { status: 'INVALID_PRODUCT_DATA', localProductId: null, candidates: [], reason: 'Sender line is missing product identity (id/sku/name)' };
  }
  if (!(line.quantityBase > 0) || !(line.conversionFactor > 0)) {
    return { status: 'INVALID_PRODUCT_DATA', localProductId: null, candidates: [], reason: 'Quantity and conversion factor must be positive' };
  }

  if (input.mapping) {
    if (!input.mapping.isActive) {
      return { status: 'INVALID_PRODUCT_DATA', localProductId: null, candidates: [toCandidate(input.mapping, 'MAPPING')], reason: 'Mapped local product is inactive' };
    }
    if (!uomNamesCompatible(line.baseUom, input.mapping.baseUomName)) {
      return { status: 'UOM_INCOMPATIBLE', localProductId: null, candidates: [toCandidate(input.mapping, 'MAPPING')], reason: `Sender base unit "${line.baseUom}" differs from local base unit "${input.mapping.baseUomName}"` };
    }
    return { status: 'MATCHED_MAPPING', localProductId: input.mapping.productId, candidates: [toCandidate(input.mapping, 'MAPPING')], reason: null };
  }

  const active = (rows: CatalogueCandidate[]) => rows.filter((r) => r.isActive);
  const barcodeHits = normalizeIdentifier(line.barcode) ? active(input.barcodeMatches) : [];
  if (barcodeHits.length === 1) {
    const hit = barcodeHits[0];
    if (!uomNamesCompatible(line.baseUom, hit.baseUomName)) {
      return { status: 'UOM_INCOMPATIBLE', localProductId: null, candidates: [toCandidate(hit, 'BARCODE')], reason: `Sender base unit "${line.baseUom}" differs from local base unit "${hit.baseUomName}"` };
    }
    return { status: 'MATCHED_BARCODE', localProductId: hit.productId, candidates: [toCandidate(hit, 'BARCODE')], reason: null };
  }
  if (barcodeHits.length > 1) {
    return { status: 'AMBIGUOUS_MATCH', localProductId: null, candidates: barcodeHits.map((c) => toCandidate(c, 'BARCODE')), reason: `Barcode "${line.barcode}" matches ${barcodeHits.length} local products` };
  }

  const skuHits = active(input.skuMatches);
  if (skuHits.length === 1) {
    const hit = skuHits[0];
    if (!uomNamesCompatible(line.baseUom, hit.baseUomName)) {
      return { status: 'UOM_INCOMPATIBLE', localProductId: null, candidates: [toCandidate(hit, 'SKU')], reason: `Sender base unit "${line.baseUom}" differs from local base unit "${hit.baseUomName}"` };
    }
    return { status: 'MATCHED_SKU', localProductId: hit.productId, candidates: [toCandidate(hit, 'SKU')], reason: null };
  }
  if (skuHits.length > 1) {
    return { status: 'AMBIGUOUS_MATCH', localProductId: null, candidates: skuHits.map((c) => toCandidate(c, 'SKU')), reason: `SKU "${line.sku}" matches ${skuHits.length} local products` };
  }

  return { status: 'MISSING_FROM_CATALOGUE', localProductId: null, candidates: [], reason: 'No local product with this barcode or SKU' };
}

export function isAutoResolvedMatch(status: ProductMatchStatus): boolean {
  return status === 'MATCHED_MAPPING' || status === 'MATCHED_BARCODE' || status === 'MATCHED_SKU';
}

// ---------------------------------------------------------------------------
// Verification math — sender dispatched qty never changes
// ---------------------------------------------------------------------------

export interface VerificationPlan {
  observedQty: number;
  acceptedQty: number;
  rejectedQty: number;
  /** observed − dispatched (negative = shortage, positive = excess). */
  variance: number;
  impliedDiscrepancies: Array<{ type: DiscrepancyType; difference: number }>;
}

export function planVerification(input: {
  dispatchedQty: number;
  observedQty: number;
  acceptedQty: number;
  senderLotNumber: string | null;
  observedLotNumber: string | null | undefined;
  senderExpiryDate: string | null;
  observedExpiryDate: string | null | undefined;
  today: string;
}): VerificationPlan {
  if (!(input.dispatchedQty > 0)) throw new Error('Dispatched quantity must be positive');
  if (!Number.isFinite(input.observedQty) || input.observedQty < 0) throw new Error('Observed quantity must be >= 0');
  if (!Number.isFinite(input.acceptedQty) || input.acceptedQty < 0) throw new Error('Accepted quantity must be >= 0');
  if (input.acceptedQty > input.observedQty + QTY_TOLERANCE) {
    throw new Error('Accepted quantity cannot exceed the physically observed quantity');
  }
  if (input.acceptedQty > input.dispatchedQty + QTY_TOLERANCE) {
    throw new Error('Accepted quantity cannot exceed the sender-dispatched quantity. Record the surplus as an EXCESS discrepancy for authorization.');
  }
  const variance = round6(input.observedQty - input.dispatchedQty);
  const rejectedQty = round6(input.observedQty - input.acceptedQty);
  const implied: VerificationPlan['impliedDiscrepancies'] = [];
  if (variance < -QTY_TOLERANCE) implied.push({ type: 'SHORTAGE', difference: variance });
  if (variance > QTY_TOLERANCE) implied.push({ type: 'EXCESS', difference: variance });
  const obsLot = normalizeIdentifier(input.observedLotNumber);
  const sendLot = normalizeIdentifier(input.senderLotNumber);
  if (obsLot && sendLot && obsLot !== sendLot) implied.push({ type: 'WRONG_BATCH', difference: 0 });
  if (input.observedExpiryDate && input.observedExpiryDate <= input.today) {
    implied.push({ type: 'EXPIRED_GOODS', difference: -input.observedQty });
  }
  return { observedQty: input.observedQty, acceptedQty: input.acceptedQty, rejectedQty, variance, impliedDiscrepancies: implied };
}

export function round6(n: number): number {
  return Math.round(n * 1_000_000) / 1_000_000;
}

// ---------------------------------------------------------------------------
// Status derivation from line state
// ---------------------------------------------------------------------------

export type LineStateForStatus = Pick<ImportLine, 'matchStatus' | 'resolutionStatus' | 'localProductId' | 'acceptedQty' | 'observedQty'> & {
  openDiscrepancies: number;
};

/** Terminal receiver states: nothing about the import can change any more. */
export function isImportTerminal(status: ImportStatus): boolean {
  return status === 'RECEIVED_POSTED' || status === 'REJECTED' || status === 'CANCELLED';
}

/**
 * An acknowledgement tells the sender the final outcome. It can only be produced once the import is
 * terminal — before that, accepted quantities and discrepancies can still change (re-verification,
 * rejected discrepancies reopen lines), so an "acknowledged" dispatch would describe a moving target.
 */
export function canAcknowledgeImport(status: ImportStatus): boolean {
  return isImportTerminal(status);
}

export function deriveImportStatus(lines: LineStateForStatus[], current: ImportStatus): ImportStatus {
  if (isImportTerminal(current)) return current;
  const active = lines.filter((l) => l.resolutionStatus !== 'REJECTED');
  if (active.length === 0) return 'REJECTED';
  const unresolved = active.some((l) => l.resolutionStatus !== 'RESOLVED' || !l.localProductId);
  if (unresolved) return 'PRODUCT_REVIEW_REQUIRED';
  const verified = active.filter((l) => l.observedQty != null && l.acceptedQty != null);
  if (verified.length === 0) return 'READY_FOR_VERIFICATION';
  if (active.some((l) => l.openDiscrepancies > 0)) return 'DISCREPANCY_REVIEW';
  if (verified.length < active.length) return 'RECEIVING_IN_PROGRESS';
  return 'RECEIVED_PENDING_POSTING';
}

export function summarizeImport(lines: ImportLine[]): ImportSummary {
  const s: ImportSummary = {
    totalLines: lines.length,
    matched: 0,
    missing: 0,
    ambiguous: 0,
    invalid: 0,
    uomIncompatible: 0,
    held: 0,
    readyForVerification: 0,
    verified: 0,
    discrepancies: 0,
    openDiscrepancies: 0,
    dispatchedQtyTotal: 0,
    acceptedQtyTotal: 0,
    outstandingQtyTotal: 0,
  };
  for (const l of lines) {
    if (l.resolutionStatus === 'RESOLVED' && l.localProductId) s.matched += 1;
    else if (l.matchStatus === 'MISSING_FROM_CATALOGUE') s.missing += 1;
    else if (l.matchStatus === 'AMBIGUOUS_MATCH') s.ambiguous += 1;
    else if (l.matchStatus === 'INVALID_PRODUCT_DATA') s.invalid += 1;
    else if (l.matchStatus === 'UOM_INCOMPATIBLE') s.uomIncompatible += 1;
    if (l.resolutionStatus === 'HELD') s.held += 1;
    if (l.resolutionStatus === 'RESOLVED' && l.localProductId && l.acceptedQty == null) s.readyForVerification += 1;
    if (l.acceptedQty != null) s.verified += 1;
    s.discrepancies += l.discrepancies.length;
    s.openDiscrepancies += l.discrepancies.filter((d) => d.status === 'OPEN').length;
    s.dispatchedQtyTotal = round6(s.dispatchedQtyTotal + l.senderQtyBase);
    if (l.resolutionStatus !== 'REJECTED') {
      const accepted = l.acceptedQty ?? 0;
      s.acceptedQtyTotal = round6(s.acceptedQtyTotal + accepted);
      s.outstandingQtyTotal = round6(s.outstandingQtyTotal + Math.max(0, l.senderQtyBase - accepted));
    }
  }
  return s;
}
