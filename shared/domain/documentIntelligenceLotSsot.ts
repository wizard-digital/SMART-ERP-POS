/**
 * Document Intelligence proposed lots — review staging only.
 * Reuses inventory-lot date rules. Does not write inventory_batches or stock.
 */
import {
  isExpiryAfterManufacturing,
  isExpiryNotPast,
  normalizeLotDate,
} from '../inventory-lot/lotRules.js';
import type { ProductLotPolicy } from '../inventory-lot/lotTypes.js';
import { docIntIsCalendarDate } from './documentIntelligenceDate.js';
import type { DocLineMatchResult } from './documentIntelligenceMatchingSsot.js';
import { reconcileMatchingRowsToExtraction, unresolvedCollisionRow } from './documentIntelligenceSummarySsot.js';
import {
  isTerminalDocIntelligenceStatus,
  type DocIntelligenceExtractedLine,
  type DocIntelligenceProposedLot,
  type DocIntelligenceStatus,
  type DocLotFlag,
  type DocLotReviewStatus,
} from './documentIntelligenceSsot.js';

const MONTHS: Record<string, string> = {
  jan: '01',
  feb: '02',
  mar: '03',
  apr: '04',
  may: '05',
  jun: '06',
  jul: '07',
  aug: '08',
  sep: '09',
  oct: '10',
  nov: '11',
  dec: '12',
};

export type LotDatePrecision = 'DAY' | 'MONTH' | 'UNKNOWN';

export interface InterpretedLotDate {
  iso: string | null;
  precision: LotDatePrecision;
  original: string;
  ambiguous: boolean;
  invalid: boolean;
}

/**
 * Month-only labels (AUG 2027, 08/2027): keep original precision.
 * Inventory lots require YYYY-MM-DD — do not invent a calendar day.
 */
export function interpretLotDate(
  raw: string | null | undefined,
  opts?: { preferDmy?: boolean },
): InterpretedLotDate | null {
  const parsed = readLotDate(raw, opts);
  if (parsed?.precision === 'DAY' && parsed.iso != null && !docIntIsCalendarDate(parsed.iso)) {
    return { iso: null, precision: 'UNKNOWN', original: parsed.original, ambiguous: false, invalid: true };
  }
  return parsed;
}

function readLotDate(
  raw: string | null | undefined,
  opts?: { preferDmy?: boolean },
): InterpretedLotDate | null {
  if (raw == null) return null;
  const original = String(raw).replace(/\s+/g, ' ').trim();
  if (!original) return null;
  const preferDmy = opts?.preferDmy !== false;

  const iso = original.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) {
    return { iso: original, precision: 'DAY', original, ambiguous: false, invalid: false };
  }

  const monYear = original.match(/^([A-Za-z]{3,9})[.\-\s\/]+(\d{4})$/);
  if (monYear) {
    const mm = MONTHS[monYear[1].slice(0, 3).toLowerCase()];
    if (mm) {
      return {
        iso: null,
        precision: 'MONTH',
        original,
        ambiguous: false,
        invalid: false,
      };
    }
  }

  const mmYyyy = original.match(/^(\d{1,2})[/\-.](\d{4})$/);
  if (mmYyyy) {
    const mm = Number(mmYyyy[1]);
    if (mm >= 1 && mm <= 12) {
      return { iso: null, precision: 'MONTH', original, ambiguous: false, invalid: false };
    }
  }

  // OCR variants: "25-Nov-2026", "25Nov-2026", "25:Nov-2026", "25 Nov 2026"
  const monDayYear = original.match(/^(\d{1,2})[-/:\s]?([A-Za-z]{3,9})[-/:\s](\d{2,4})$/);
  if (monDayYear) {
    const dd = monDayYear[1].padStart(2, '0');
    const mm = MONTHS[monDayYear[2].slice(0, 3).toLowerCase()];
    let yyyy = monDayYear[3];
    if (yyyy.length === 2) yyyy = `20${yyyy}`;
    if (mm) {
      return {
        iso: `${yyyy}-${mm}-${dd}`,
        precision: 'DAY',
        original,
        ambiguous: false,
        invalid: false,
      };
    }
  }

  const dmy = original.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
  if (dmy) {
    const a = Number(dmy[1]);
    const b = Number(dmy[2]);
    let yyyy = dmy[3];
    if (yyyy.length === 2) yyyy = `20${yyyy}`;
    const pad = (n: number) => String(n).padStart(2, '0');
    if (a > 12 && b >= 1 && b <= 12) {
      return {
        iso: `${yyyy}-${pad(b)}-${pad(a)}`,
        precision: 'DAY',
        original,
        ambiguous: false,
        invalid: false,
      };
    }
    if (b > 12 && a >= 1 && a <= 12) {
      return {
        iso: `${yyyy}-${pad(a)}-${pad(b)}`,
        precision: 'DAY',
        original,
        ambiguous: false,
        invalid: false,
      };
    }
    if (a >= 1 && a <= 12 && b >= 1 && b <= 12) {
      void preferDmy;
      // 05/05/2029 reads the same in either order.
      if (a === b && yyyy.length === 4) {
        return { iso: `${yyyy}-${pad(a)}-${pad(b)}`, precision: 'DAY', original, ambiguous: false, invalid: false };
      }
      return {
        iso: null,
        precision: 'DAY',
        original,
        ambiguous: true,
        invalid: false,
      };
    }
    return { iso: null, precision: 'UNKNOWN', original, ambiguous: false, invalid: true };
  }

  // Compact DDMMYYYY / MMDDYYYY (common on Tally / pharmacy invoices without separators).
  const compact8 = original.match(/^(\d{2})(\d{2})(\d{4})$/);
  if (compact8) {
    const pad = (n: number) => String(n).padStart(2, '0');
    const a = Number(compact8[1]);
    const b = Number(compact8[2]);
    const yyyy = Number(compact8[3]);
    const validY = yyyy >= 1990 && yyyy <= 2100;
    const asIso = (dd: number, mm: number) => {
      if (!validY || mm < 1 || mm > 12 || dd < 1 || dd > 31) return null;
      const iso = `${yyyy}-${pad(mm)}-${pad(dd)}`;
      const dt = new Date(`${iso}T00:00:00Z`);
      if (Number.isNaN(dt.getTime())) return null;
      if (dt.toISOString().slice(0, 10) !== iso) return null;
      return iso;
    };
    if (preferDmy) {
      const dmyIso = asIso(a, b);
      if (dmyIso) {
        return { iso: dmyIso, precision: 'DAY', original, ambiguous: false, invalid: false };
      }
      const mdyIso = asIso(b, a);
      if (mdyIso) {
        return { iso: mdyIso, precision: 'DAY', original, ambiguous: false, invalid: false };
      }
    } else {
      const mdyIso = asIso(a, b);
      if (mdyIso) {
        return { iso: mdyIso, precision: 'DAY', original, ambiguous: false, invalid: false };
      }
      const dmyIso = asIso(b, a);
      if (dmyIso) {
        return { iso: dmyIso, precision: 'DAY', original, ambiguous: false, invalid: false };
      }
    }
    return { iso: null, precision: 'UNKNOWN', original, ambiguous: false, invalid: true };
  }

  if (/^[?\s#*_xX.\-]{2,}$/.test(original) || /unreadable|illegible|blur/i.test(original)) {
    return { iso: null, precision: 'UNKNOWN', original, ambiguous: false, invalid: true };
  }

  return { iso: null, precision: 'UNKNOWN', original, ambiguous: true, invalid: false };
}

/**
 * True when a supplier/Tally ": CODE" is an 8-digit calendar date (expiry candidate),
 * not a generic alphanumeric SKU/batch.
 */
export function tallyCodeLooksLikeExpiryDate(
  code: string | null | undefined,
  opts?: { preferDmy?: boolean; asOfYear?: number },
): InterpretedLotDate | null {
  const raw = String(code ?? '').trim();
  if (!/^\d{8}$/.test(raw)) return null;
  const parsed = interpretLotDate(raw, opts);
  if (!parsed || parsed.ambiguous || parsed.invalid || !parsed.iso || parsed.precision !== 'DAY') {
    return null;
  }
  // 8-digit historic codes (e.g. 04012019) are usually batch/SKU ids, not expiry.
  // Only treat as document expiry when the year is near-current / future.
  const year = Number(parsed.iso.slice(0, 4));
  const asOfYear = opts?.asOfYear ?? new Date().getUTCFullYear();
  if (year < asOfYear - 1 || year > asOfYear + 20) return null;
  return parsed;
}

export function emptyProposedLot(
  partial: Partial<DocIntelligenceProposedLot> = {},
): DocIntelligenceProposedLot {
  return {
    batchNumber: null,
    manufacturingDate: null,
    expiryDate: null,
    expiryPrecision: 'UNKNOWN',
    originalExpiryText: null,
    originalMfgText: null,
    quantity: null,
    uom: null,
    sourcePage: null,
    fieldConfidence: 0.4,
    reviewStatus: 'MISSING',
    flags: [],
    ...partial,
  };
}

export function annotateProposedLot(
  lot: DocIntelligenceProposedLot,
  asOfDate: string,
  policy?: ProductLotPolicy | null,
): DocIntelligenceProposedLot {
  const flags = new Set<DocLotFlag>(lot.flags);
  let reviewStatus: DocLotReviewStatus = lot.reviewStatus;

  if (lot.reviewStatus === 'UNREADABLE' || flags.has('UNREADABLE')) {
    flags.add('UNREADABLE');
    return { ...lot, flags: [...flags], reviewStatus: 'UNREADABLE', batchNumber: lot.batchNumber, expiryDate: null };
  }

  const expiry = normalizeLotDate(lot.expiryDate);
  const mfg = normalizeLotDate(lot.manufacturingDate);
  const asOf = normalizeLotDate(asOfDate) || asOfDate.slice(0, 10);

  if (lot.expiryPrecision === 'MONTH') flags.add('MONTH_PRECISION');
  if (flags.has('AMBIGUOUS_DATE') || lot.expiryPrecision === 'MONTH') {
    reviewStatus = 'NEEDS_CONFIRMATION';
  }
  if (expiry && !isExpiryNotPast(expiry, asOf)) flags.add('EXPIRED');
  if (expiry && mfg && !isExpiryAfterManufacturing(expiry, mfg)) flags.add('MFG_AFTER_EXPIRY');
  if (policy?.trackExpiry && !expiry && lot.expiryPrecision !== 'MONTH') {
    flags.add('MISSING_EXPIRY');
  }

  if (flags.has('EXPIRED') || flags.has('MFG_AFTER_EXPIRY') || flags.has('CONFLICTING')) {
    reviewStatus = 'NEEDS_CONFIRMATION';
  }
  if (lot.batchNumber && (expiry || lot.expiryPrecision === 'MONTH') && reviewStatus !== 'NEEDS_CONFIRMATION') {
    reviewStatus = 'EXTRACTED';
  }

  return { ...lot, flags: [...flags], reviewStatus };
}

/** Draft GR may copy identity fields only when they are not invented or ambiguous. */
export function proposedLotUsableOnDraftGr(lot: DocIntelligenceProposedLot): {
  batchNumber: string | null;
  expiryDate: string | null;
} {
  if (lot.reviewStatus === 'UNREADABLE') {
    return { batchNumber: null, expiryDate: null };
  }
  const batch =
    lot.batchNumber && !lot.flags.includes('UNREADABLE') ? lot.batchNumber : null;
  const expiry =
    lot.expiryDate &&
    docIntIsCalendarDate(lot.expiryDate) &&
    lot.expiryPrecision === 'DAY' &&
    !lot.flags.includes('AMBIGUOUS_DATE') &&
    !lot.flags.includes('MONTH_PRECISION')
      ? lot.expiryDate
      : null;
  return { batchNumber: batch, expiryDate: expiry };
}

/**
 * When the catalogue product tracks expiry, pick a usable DAY expiry from the document
 * so the operator does not re-type it on review / draft GR.
 *
 * Integrity:
 * - Off when trackExpiry is false
 * - Never invents MONTH / ambiguous / unreadable dates
 * - Never auto-picks when lots conflict or multiple distinct DAY expiries exist
 * - Idempotent: same inputs → same single ISO or null
 */
export function pickDocumentExpiryWhenProductTracksExpiry(
  line: Partial<DocIntelligenceExtractedLine> | null | undefined,
  trackExpiry: boolean | null | undefined,
): string | null {
  if (!trackExpiry) return null;
  const dates = new Set<string>();
  for (const lot of line?.proposedLots ?? []) {
    const flags = lot.flags ?? [];
    if (
      flags.includes('CONFLICTING') ||
      flags.includes('AMBIGUOUS_DATE') ||
      flags.includes('UNREADABLE') ||
      lot.reviewStatus === 'UNREADABLE'
    ) {
      return null;
    }
    const usable = proposedLotUsableOnDraftGr(lot as DocIntelligenceProposedLot);
    if (usable.expiryDate) dates.add(usable.expiryDate);
  }
  if (dates.size !== 1) return null;
  return [...dates][0] ?? null;
}

/** Detection only — never inventory policy. Empty review lots are not shown. */
export function detectedLotSignals(lot: Partial<DocIntelligenceProposedLot> | null | undefined): {
  hasBatch: boolean;
  hasExpiry: boolean;
  hasMfg: boolean;
  unreadable: boolean;
  uncertain: boolean;
  detected: boolean;
} {
  const flags = lot?.flags ?? [];
  const hasBatch = Boolean(lot?.batchNumber && String(lot.batchNumber).trim());
  const hasExpiry = Boolean(
    (lot?.expiryDate && String(lot.expiryDate).trim()) ||
      (lot?.operatorValues?.expiry && String(lot.operatorValues.expiry).trim()) ||
      (lot?.operatorValues?.expiry !== null && lot?.originalExpiryText && String(lot.originalExpiryText).trim()),
  );
  const hasMfg = Boolean(
    (lot?.manufacturingDate && String(lot.manufacturingDate).trim()) ||
      (lot?.operatorValues?.manufacturing && String(lot.operatorValues.manufacturing).trim()) ||
      (lot?.operatorValues?.manufacturing !== null && lot?.originalMfgText && String(lot.originalMfgText).trim()),
  );
  const unreadable = lot?.reviewStatus === 'UNREADABLE' || flags.includes('UNREADABLE');
  const uncertain =
    unreadable ||
    flags.some((f) => f === 'AMBIGUOUS_DATE' || f === 'CONFLICTING' || f === 'ASSOCIATION_AMBIGUOUS');
  return {
    hasBatch,
    hasExpiry,
    hasMfg,
    unreadable,
    uncertain,
    detected: hasBatch || hasExpiry || hasMfg || unreadable,
  };
}

/** True when extraction already carries an expiry signal (ISO or original text). */
export function documentLineHasExpirySignal(
  line: Partial<DocIntelligenceExtractedLine> | null | undefined,
): boolean {
  return (line?.proposedLots ?? []).some((lot) => detectedLotSignals(lot).hasExpiry);
}

export function docIntLotReviewVisibility(
  lots: Array<Partial<DocIntelligenceProposedLot>> | null | undefined,
  opts?: { userRequestedManualEntry?: boolean },
): {
  showDetectedLots: boolean;
  showManualEntry: boolean;
  showQtyPerBatch: boolean;
  showOptionalActions: boolean;
  visibleLots: Array<Partial<DocIntelligenceProposedLot>>;
  warning: string | null;
} {
  const visibleLots = (lots ?? []).filter((l) => detectedLotSignals(l).detected);
  const uncertain = visibleLots.some((l) => detectedLotSignals(l).uncertain);
  const showManualEntry = Boolean(opts?.userRequestedManualEntry);
  return {
    showDetectedLots: visibleLots.length > 0,
    showManualEntry,
    showQtyPerBatch: visibleLots.length > 1,
    showOptionalActions: true,
    visibleLots,
    warning: uncertain
      ? 'Batch or expiry could not be read with certainty — confirm or leave blank. Nothing was invented.'
      : null,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Proposed-lot identity + quantity SSOT (server extraction, persistence, review UI)
//
// Invariants (idempotent — normalize(normalize(x)) === normalize(x)):
//  • A line never carries two lots with the same identity.
//      - Batched lot identity: batch number (case-insensitive) + compatible dates.
//      - Batch-less lot identity: expiry + manufacturing date.
//      - A batch-less lot whose dates are already carried by a batched lot is redundant.
//  • A batch read from the document is kept as-is (Tally ": CODE" is the document batch).
//  • Lots with no batch, date, or unreadable signal are dropped (nothing invented).
//  • One lot on a line → its quantity is the line quantity.
//  • Several lots → quantities must be explicit and sum to the line quantity,
//    otherwise every lot is flagged QUANTITY_UNCONFIRMED (draft GR refuses to seed).
// ─────────────────────────────────────────────────────────────────────────────

const QTY_SCALE = 1_000_000;

function roundLotQty(n: number): number {
  return Math.round(n * QTY_SCALE) / QTY_SCALE;
}

function positiveQty(v: unknown): number | null {
  const n = typeof v === 'number' ? v : v == null || v === '' ? NaN : Number(v);
  return Number.isFinite(n) && n > 0 ? roundLotQty(n) : null;
}

function cleanText(v: unknown): string {
  return v == null ? '' : String(v).trim();
}

function lotExpiryKey(lot: Partial<DocIntelligenceProposedLot>): string {
  if (lot.operatorValues?.expiry === null) return '';
  if (!lot.expiryDate && lot.operatorValues?.expiry) return cleanText(lot.operatorValues.expiry).toLowerCase();
  return (normalizeLotDate(lot.expiryDate ?? null) || cleanText(lot.originalExpiryText)).toLowerCase();
}

function lotMfgKey(lot: Partial<DocIntelligenceProposedLot>): string {
  if (lot.operatorValues?.manufacturing === null) return '';
  return (normalizeLotDate(lot.manufacturingDate ?? null) || cleanText(lot.originalMfgText)).toLowerCase();
}

export function proposedLotHasDateEvidence(lot: Partial<DocIntelligenceProposedLot> | null | undefined): boolean {
  return Boolean(
    cleanText(lot?.expiryDate) ||
      cleanText(lot?.originalExpiryText) ||
      cleanText(lot?.manufacturingDate) ||
      cleanText(lot?.originalMfgText),
  );
}

const REVIEW_STATUS_PRIORITY: DocLotReviewStatus[] = [
  'CONFIRMED',
  'NEEDS_CONFIRMATION',
  'EXTRACTED',
  'UNREADABLE',
  'MISSING',
];

function strongerReviewStatus(a: DocLotReviewStatus, b: DocLotReviewStatus): DocLotReviewStatus {
  for (const s of REVIEW_STATUS_PRIORITY) {
    if (a === s || b === s) return s;
  }
  return a;
}

const OCR_CONFUSABLE: Record<string, string> = { o: '0', i: '1', l: '1', '|': '1', s: '5', z: '2', b: '8', e: 'c', g: '9' };

/** Batch text folded over characters OCR commonly swaps (Gcdh0061 / Gedh0061, Wtl5013 / Wt15013). */
function ocrBatchFold(batch: string): string {
  return [...batch.toLowerCase()].map((ch) => OCR_CONFUSABLE[ch] ?? ch).join('');
}

function datesCompatible(a: DocIntelligenceProposedLot, b: DocIntelligenceProposedLot): boolean {
  // A field the operator cleared must not be refilled by merging another reading.
  for (const field of ['batch', 'expiry', 'manufacturing'] as const) {
    const read = (l: DocIntelligenceProposedLot) =>
      field === 'batch' ? l.batchNumber : field === 'expiry' ? l.expiryDate || (l.operatorValues?.expiry === null ? null : l.originalExpiryText) : l.manufacturingDate;
    if (a.operatorValues?.[field] === null && cleanText(read(b))) return false;
    if (b.operatorValues?.[field] === null && cleanText(read(a))) return false;
  }
  const ae = lotExpiryKey(a);
  const be = lotExpiryKey(b);
  const am = lotMfgKey(a);
  const bm = lotMfgKey(b);
  return (!ae || !be || ae === be) && (!am || !bm || am === bm);
}

function mergeSameLot(a: DocIntelligenceProposedLot, b: DocIntelligenceProposedLot): DocIntelligenceProposedLot {
  const aExpPrecision = a.expiryPrecision ?? 'UNKNOWN';
  return {
    ...a,
    batchNumber: cleanText(a.batchNumber) ? a.batchNumber : b.batchNumber ?? null,
    expiryDate: a.expiryDate || b.expiryDate || null,
    originalExpiryText: a.originalExpiryText || b.originalExpiryText || null,
    expiryPrecision: aExpPrecision !== 'UNKNOWN' ? aExpPrecision : b.expiryPrecision ?? 'UNKNOWN',
    manufacturingDate: a.manufacturingDate || b.manufacturingDate || null,
    originalMfgText: a.originalMfgText || b.originalMfgText || null,
    quantity: positiveQty(a.quantity) ?? positiveQty(b.quantity),
    uom: a.uom ?? b.uom ?? null,
    sourcePage: a.sourcePage ?? b.sourcePage ?? null,
    fieldConfidence: Math.max(a.fieldConfidence ?? 0, b.fieldConfidence ?? 0),
    reviewStatus: strongerReviewStatus(a.reviewStatus ?? 'MISSING', b.reviewStatus ?? 'MISSING'),
    flags: [...new Set([...(a.flags ?? []), ...(b.flags ?? [])])],
    ...(a.labelAssociationNeedsConfirm || b.labelAssociationNeedsConfirm
      ? { labelAssociationNeedsConfirm: true }
      : {}),
    ...(a.operatorValues || b.operatorValues
      ? { operatorValues: { ...(b.operatorValues ?? {}), ...(a.operatorValues ?? {}) } }
      : {}),
  };
}

function completeLot(lot: Partial<DocIntelligenceProposedLot>): DocIntelligenceProposedLot {
  const out = emptyProposedLot({
    ...lot,
    batchNumber: cleanText(lot.batchNumber) ? cleanText(lot.batchNumber) : null,
    flags: [...(lot.flags ?? [])],
  });
  // ISO day text is never ambiguous; that flag on it is left over from an operator's edit.
  if (
    out.flags.includes('AMBIGUOUS_DATE') &&
    (docIntIsCalendarDate(cleanText(out.originalExpiryText)) ||
      (docIntIsCalendarDate(out.operatorValues?.expiry) && out.operatorValues?.expiry === out.expiryDate))
  ) {
    out.flags = out.flags.filter((f) => f !== 'AMBIGUOUS_DATE');
    if (
      out.reviewStatus === 'NEEDS_CONFIRMATION' &&
      out.expiryPrecision !== 'MONTH' &&
      !out.flags.some((f) => CONFIRMATION_FLAGS.includes(f))
    ) {
      out.reviewStatus = 'CONFIRMED';
    }
  }
  return out;
}

export interface ProposedLotQuantityAllocation {
  /** True when receiving these lots would receive exactly the line quantity. */
  balanced: boolean;
  lineQuantity: number | null;
  lotTotal: number | null;
  reason: 'SINGLE_OR_NONE' | 'BALANCED' | 'MISSING_LOT_QUANTITY' | 'SUM_MISMATCH';
}

/** SSOT: whether a line's lots can be received as-is without over/under receiving. */
export function proposedLotQuantityAllocation(
  lineQuantity: unknown,
  lots: ReadonlyArray<Partial<DocIntelligenceProposedLot>> | null | undefined,
): ProposedLotQuantityAllocation {
  const lineQty = positiveQty(lineQuantity);
  const list = lots ?? [];
  if (list.length <= 1) {
    return { balanced: true, lineQuantity: lineQty, lotTotal: lineQty, reason: 'SINGLE_OR_NONE' };
  }
  let total = 0;
  for (const lot of list) {
    const q = positiveQty(lot.quantity);
    if (q == null) {
      return { balanced: false, lineQuantity: lineQty, lotTotal: null, reason: 'MISSING_LOT_QUANTITY' };
    }
    total = roundLotQty(total + q);
  }
  if (lineQty != null && Math.abs(total - lineQty) > 1 / QTY_SCALE) {
    return { balanced: false, lineQuantity: lineQty, lotTotal: total, reason: 'SUM_MISMATCH' };
  }
  return { balanced: true, lineQuantity: lineQty, lotTotal: total, reason: 'BALANCED' };
}

const CONFIRMATION_FLAGS: DocLotFlag[] = [
  'AMBIGUOUS_DATE',
  'MONTH_PRECISION',
  'EXPIRED',
  'MFG_AFTER_EXPIRY',
  'CONFLICTING',
  'ASSOCIATION_AMBIGUOUS',
  'UNREADABLE',
];

function applyQuantityFlag(
  lot: DocIntelligenceProposedLot,
  unconfirmed: boolean,
): DocIntelligenceProposedLot {
  const had = lot.flags.includes('QUANTITY_UNCONFIRMED');
  if (unconfirmed) {
    if (had && lot.reviewStatus === 'NEEDS_CONFIRMATION') return lot;
    return {
      ...lot,
      flags: had ? lot.flags : [...lot.flags, 'QUANTITY_UNCONFIRMED'],
      reviewStatus:
        lot.reviewStatus === 'UNREADABLE' || lot.reviewStatus === 'CONFIRMED'
          ? lot.reviewStatus
          : 'NEEDS_CONFIRMATION',
    };
  }
  if (!had) return lot;
  const flags = lot.flags.filter((f) => f !== 'QUANTITY_UNCONFIRMED');
  // Only undo the confirmation this rule caused — never clear other review reasons.
  const otherReason =
    flags.some((f) => CONFIRMATION_FLAGS.includes(f)) ||
    Boolean(lot.labelAssociationNeedsConfirm) ||
    (lot.fieldConfidence ?? 0) < 0.45;
  const reviewStatus =
    lot.reviewStatus === 'NEEDS_CONFIRMATION' && !otherReason
      ? cleanText(lot.batchNumber) || proposedLotHasDateEvidence(lot)
        ? 'EXTRACTED'
        : 'MISSING'
      : lot.reviewStatus;
  return { ...lot, flags, reviewStatus };
}

/**
 * SSOT normalizer for one line's proposed lots. Pure + idempotent.
 * Used by every extraction/merge path, on every persist, and by the review UI.
 */
export function normalizeProposedLots(
  lots: ReadonlyArray<Partial<DocIntelligenceProposedLot>> | null | undefined,
  line: { quantity?: unknown; uom?: string | null; supplierProductCode?: string | null },
): DocIntelligenceProposedLot[] {
  const candidates = (lots ?? [])
    .map((l) => completeLot(l))
    .filter((l) => detectedLotSignals(l).detected);

  // 1. Batched lots — same batch merges when dates are compatible; incompatible = conflict.
  const batched: DocIntelligenceProposedLot[] = [];
  const conflictBatches = new Set<string>();
  for (const lot of candidates) {
    const batch = cleanText(lot.batchNumber).toLowerCase();
    if (!batch) continue;
    const idx = batched.findIndex(
      (b) => cleanText(b.batchNumber).toLowerCase() === batch && datesCompatible(b, lot),
    );
    if (idx >= 0) {
      batched[idx] = mergeSameLot(batched[idx], lot);
      continue;
    }
    // Same lot read twice, one copy with an OCR character swap: merge only when one copy is
    // batch-only (nothing to contradict) and the dates agree. The line's own code text wins.
    const fold = ocrBatchFold(batch);
    const misread = batched.findIndex(
      (b) =>
        cleanText(b.batchNumber).toLowerCase() !== batch &&
        ocrBatchFold(cleanText(b.batchNumber)) === fold &&
        (!proposedLotHasDateEvidence(b) || !proposedLotHasDateEvidence(lot)) &&
        datesCompatible(b, lot),
    );
    if (misread >= 0) {
      const merged = mergeSameLot(batched[misread], lot);
      const code = cleanText(line.supplierProductCode).toLowerCase();
      if (code && code === batch && cleanText(batched[misread].batchNumber).toLowerCase() !== code) {
        merged.batchNumber = cleanText(lot.batchNumber);
      }
      batched[misread] = merged;
      continue;
    }
    if (batched.some((b) => cleanText(b.batchNumber).toLowerCase() === batch)) {
      conflictBatches.add(batch);
    }
    batched.push(lot);
  }

  // 2. Batch-less lots — dedupe by dates; absorb into the single compatible batched lot.
  const batchless: DocIntelligenceProposedLot[] = [];
  for (const lot of candidates) {
    if (cleanText(lot.batchNumber)) continue;
    const hasDates = proposedLotHasDateEvidence(lot);
    if (hasDates) {
      // A batched lot with no dates yet is compatible too (e.g. Tally batch + OCR expiry).
      const compatible = batched.map((b, i) => ({ b, i })).filter(({ b }) => datesCompatible(b, lot));
      if (compatible.length === 1) {
        batched[compatible[0].i] = mergeSameLot(batched[compatible[0].i], lot);
        continue;
      }
      if (compatible.length > 1) {
        const addsNothing = compatible.every(
          ({ b }) =>
            (!lotExpiryKey(lot) || lotExpiryKey(lot) === lotExpiryKey(b)) &&
            (!lotMfgKey(lot) || lotMfgKey(lot) === lotMfgKey(b)),
        );
        if (addsNothing) continue;
      }
    } else if (batched.length) {
      // Unreadable-only placeholder adds nothing next to a readable batch.
      continue;
    }
    const key = `${lotExpiryKey(lot)}|${lotMfgKey(lot)}`;
    const idx = batchless.findIndex((b) => `${lotExpiryKey(b)}|${lotMfgKey(b)}` === key);
    if (idx >= 0) {
      batchless[idx] = mergeSameLot(batchless[idx], lot);
    } else {
      batchless.push(lot);
    }
  }

  let out = [...batched, ...batchless].map((lot) => {
    const batch = cleanText(lot.batchNumber).toLowerCase();
    if (!batch || !conflictBatches.has(batch)) return lot;
    return {
      ...lot,
      flags: lot.flags.includes('CONFLICTING') ? lot.flags : [...lot.flags, 'CONFLICTING' as const],
      reviewStatus: lot.reviewStatus === 'UNREADABLE' ? lot.reviewStatus : ('NEEDS_CONFIRMATION' as const),
    };
  });

  // 3. Quantity — line quantity is authoritative.
  const lineQty = positiveQty(line.quantity);
  if (out.length === 1) {
    const only = out[0];
    out = [
      applyQuantityFlag(
        {
          ...only,
          quantity: lineQty ?? positiveQty(only.quantity),
          uom: only.uom ?? line.uom ?? null,
        },
        false,
      ),
    ];
  } else if (out.length > 1) {
    out = out.map((l) => ({ ...l, quantity: positiveQty(l.quantity), uom: l.uom ?? line.uom ?? null }));
    const allocation = proposedLotQuantityAllocation(lineQty, out);
    out = out.map((l) => applyQuantityFlag(l, !allocation.balanced));
  }
  return out;
}

/** Line-level wrapper — preserves `proposedLots` shape (undefined stays undefined). */
export function normalizeLineProposedLots<T extends DocIntelligenceExtractedLine>(line: T): T {
  if (line.proposedLots == null) return line;
  return { ...line, proposedLots: normalizeProposedLots(line.proposedLots, line) };
}

function stableJson(value: unknown): string {
  return JSON.stringify(value, (_k, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, (v as Record<string, unknown>)[k]]))
      : v,
  );
}

/** Order-insensitive equality of two lot lists after normalization against the same line. */
export function proposedLotsEquivalent(
  a: ReadonlyArray<Partial<DocIntelligenceProposedLot>> | null | undefined,
  b: ReadonlyArray<Partial<DocIntelligenceProposedLot>> | null | undefined,
  line: { quantity?: unknown; uom?: string | null; supplierProductCode?: string | null },
): boolean {
  return stableJson(normalizeProposedLots(a, line)) === stableJson(normalizeProposedLots(b, line));
}

export interface DocIntLotReviewDraftInput {
  /** Lots as stored on the server for this line. */
  lots: ReadonlyArray<Partial<DocIntelligenceProposedLot>> | null | undefined;
  lineQuantity?: number | null;
  lineUom?: string | null;
  supplierProductCode?: string | null;
  productTracksExpiry?: boolean;
  documentExpiryAuto?: string | null;
}

export interface DocIntLotReviewDraft {
  /** Rows the review UI shows (may include one empty placeholder row for required expiry). */
  draft: Array<Partial<DocIntelligenceProposedLot>>;
  /** Open manual entry fields; null = leave the operator's current choice unchanged. */
  manualEntry: boolean | null;
  /**
   * Lots to persist automatically (document expiry carried onto the lots), or null when the
   * server already holds exactly these lots. Never non-null twice for the same server state.
   */
  autoSaveLots: DocIntelligenceProposedLot[] | null;
}

/**
 * Review UI state for one line, derived only from server lots (pure).
 * The auto-save proposal is the normalized draft and is suppressed when it equals what the
 * server holds, so open → save → re-open cannot loop or add rows.
 */
export function docIntLotReviewDraft(input: DocIntLotReviewDraftInput): DocIntLotReviewDraft {
  const line = {
    quantity: input.lineQuantity ?? null,
    uom: input.lineUom ?? null,
    supplierProductCode: input.supplierProductCode ?? null,
  };
  const base = normalizeProposedLots(input.lots, line);
  const hasDetected = base.length > 0;
  const docExpiry = input.documentExpiryAuto || null;
  let draft: Array<Partial<DocIntelligenceProposedLot>> = base;

  if (input.productTracksExpiry && docExpiry) {
    draft = base.length
      ? base.map((lot) =>
          // A lot that already has its own expiry keeps it and its precision (never upgraded to DAY).
          lot.expiryDate || lot.operatorValues?.expiry === null
            ? lot
            : {
                ...lot,
                expiryDate: docExpiry,
                expiryPrecision: 'DAY' as const,
                originalExpiryText: lot.originalExpiryText || docExpiry,
              },
        )
      : [
          emptyProposedLot({
            expiryDate: docExpiry,
            expiryPrecision: 'DAY',
            originalExpiryText: docExpiry,
            reviewStatus: 'EXTRACTED',
          }),
        ];
  } else if (input.productTracksExpiry && !base.length) {
    draft = [
      {
        batchNumber: null,
        expiryDate: '',
        expiryPrecision: 'UNKNOWN',
        originalExpiryText: null,
        quantity: null,
        reviewStatus: 'MISSING',
        flags: ['MISSING_EXPIRY'],
      },
    ];
  }

  const hasDocExpiry =
    Boolean(docExpiry) ||
    draft.some(
      (l) =>
        (Boolean(l.expiryDate) && l.expiryPrecision === 'DAY') ||
        Boolean(l.originalExpiryText && l.expiryDate),
    );
  const manualEntry =
    hasDetected || input.productTracksExpiry
      ? Boolean(input.productTracksExpiry && !hasDocExpiry && !hasDetected)
      : null;

  let autoSaveLots: DocIntelligenceProposedLot[] | null = null;
  // Only the unambiguous document expiry is carried (conflicting / ambiguous lots: nothing).
  if (input.productTracksExpiry && docExpiry) {
    const candidate = normalizeProposedLots(draft, line);
    if (candidate.length && stableJson(candidate) !== stableJson(base)) {
      autoSaveLots = candidate;
    }
  }

  return { draft, manualEntry, autoSaveLots };
}

/**
 * Line identity: `sourceLineNumber` is the key matching, skip, draft PO/GR and integrity checks
 * use, so it must be a unique positive integer. The first holder of a number keeps it; each later
 * duplicate (or invalid number) takes the next unused number. `renumber(from, occurrence)` maps a
 * paired row (e.g. a matching line) the same way. Pure and idempotent.
 */
export function uniqueSourceLineNumbers<T extends { sourceLineNumber: number }>(
  lines: readonly T[],
): { lines: T[]; changed: boolean; renumber: (from: number, occurrence: number) => number } {
  const valid = (n: unknown): n is number => Number.isInteger(n) && (n as number) > 0;
  let next = lines.reduce((max, l) => (valid(l.sourceLineNumber) ? Math.max(max, l.sourceLineNumber) : max), 0) + 1;
  const seen = new Map<number, number>();
  const moves = new Map<string, number>();
  const out = lines.map((line) => {
    const n = line.sourceLineNumber;
    const occurrence = seen.get(n) ?? 0;
    seen.set(n, occurrence + 1);
    if (valid(n) && occurrence === 0) return line;
    const to = next++;
    moves.set(`${n}#${occurrence}`, to);
    return { ...line, sourceLineNumber: to };
  });
  return {
    lines: out,
    changed: moves.size > 0,
    renumber: (from, occurrence) => moves.get(`${from}#${occurrence}`) ?? from,
  };
}

const NUMERIC_DATE = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/;

/**
 * The day/month order a document proves by itself: a printed date that reads only one way
 * (31/07/2029 is DMY, 07/31/2029 is MDY). Dates proving both orders prove nothing.
 */
export function documentDateOrder(
  texts: Iterable<string | null | undefined>,
): { order: 'DMY' | 'MDY'; evidence: string } | null {
  let found: { order: 'DMY' | 'MDY'; evidence: string } | null = null;
  for (const text of texts) {
    const m = cleanText(text).match(NUMERIC_DATE);
    if (!m) continue;
    const a = Number(m[1]);
    const b = Number(m[2]);
    const order = a > 12 && b >= 1 && b <= 12 ? 'DMY' : b > 12 && a >= 1 && a <= 12 ? 'MDY' : null;
    if (!order) continue;
    if (found && found.order !== order) return null;
    found ??= { order, evidence: cleanText(text) };
  }
  return found;
}

function dateInOrder(text: string | null | undefined, order: 'DMY' | 'MDY'): string | null {
  const m = cleanText(text).match(NUMERIC_DATE);
  if (!m) return null;
  const [day, month] = order === 'DMY' ? [Number(m[1]), Number(m[2])] : [Number(m[2]), Number(m[1])];
  const year = m[3]!.length === 2 ? `20${m[3]}` : m[3]!;
  if (year.length !== 4) return null;
  const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const dt = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(dt.getTime()) && dt.toISOString().slice(0, 10) === iso ? iso : null;
}

function lotInDocumentDateOrder(
  lot: DocIntelligenceProposedLot,
  order: 'DMY' | 'MDY',
  asOfDate: string,
): DocIntelligenceProposedLot {
  // An operator's confirmed lot is theirs; only machine readings are settled here.
  if (lot.reviewStatus === 'CONFIRMED' || lot.reviewStatus === 'UNREADABLE') return lot;
  const expiry =
    lot.flags.includes('AMBIGUOUS_DATE') && lot.operatorValues?.expiry === undefined
      ? dateInOrder(lot.originalExpiryText, order)
      : null;
  const mfg =
    !lot.manufacturingDate &&
    lot.operatorValues?.manufacturing === undefined &&
    interpretLotDate(lot.originalMfgText)?.ambiguous
      ? dateInOrder(lot.originalMfgText, order)
      : null;
  if (!expiry && !mfg) return lot;
  const flags = lot.flags.filter((f) => !(expiry && f === 'AMBIGUOUS_DATE'));
  if (!flags.includes('DATE_ORDER_INFERRED')) flags.push('DATE_ORDER_INFERRED');
  // Same review outcome as an unambiguous date read off the same page.
  const otherReason = flags.some((f) => CONFIRMATION_FLAGS.includes(f)) || Boolean(lot.labelAssociationNeedsConfirm);
  const next: DocIntelligenceProposedLot = {
    ...lot,
    ...(expiry ? { expiryDate: expiry, expiryPrecision: 'DAY' as const } : {}),
    ...(mfg ? { manufacturingDate: mfg } : {}),
    flags,
    reviewStatus: lot.reviewStatus === 'NEEDS_CONFIRMATION' && !otherReason ? 'EXTRACTED' : lot.reviewStatus,
  };
  return annotateProposedLot(next, asOfDate);
}

/**
 * Settle ambiguous d/m lot dates using the order the same document proves (lot dates and
 * header dates). No proof, or conflicting proof, leaves them for the operator.
 */
export function linesInDocumentDateOrder<L extends DocIntelligenceExtractedLine>(
  lines: L[],
  header?: { originalDocumentDateText?: string | null; originalDueDateText?: string | null } | null,
  asOfDate: string = new Date().toISOString().slice(0, 10),
): L[] {
  const lots = lines.flatMap((l) => l.proposedLots ?? []);
  if (!lots.some((l) => l.flags?.includes('AMBIGUOUS_DATE') || (!l.manufacturingDate && l.originalMfgText))) {
    return lines;
  }
  const proof = documentDateOrder([
    ...lots.flatMap((l) => [l.originalExpiryText, l.originalMfgText]),
    header?.originalDocumentDateText,
    header?.originalDueDateText,
  ]);
  if (!proof) return lines;
  return lines.map((line) => {
    if (!line.proposedLots?.length) return line;
    const next = line.proposedLots.map((lot) => {
      const complete = completeLot(lot);
      const ordered = lotInDocumentDateOrder(complete, proof.order, asOfDate);
      return ordered === complete ? lot : ordered;
    });
    return next.every((lot, i) => lot === line.proposedLots![i]) ? line : { ...line, proposedLots: next };
  });
}

/**
 * Persist chokepoint for a staging state: unique extraction line numbers (matching rows follow
 * their extraction line by occurrence order) and normalized proposed lots on every line.
 */
export function normalizeStateProposedLots<
  S extends {
    extraction?: {
      lines?: DocIntelligenceExtractedLine[];
      header?: { originalDocumentDateText?: string | null; originalDueDateText?: string | null } | null;
    } | null;
    matching?: { lines?: Array<{ sourceLineNumber: number }> } | null;
    status?: DocIntelligenceStatus;
    linkedBusiness?: { purchaseOrderId?: string | null } | null;
  },
>(state: S): { state: S } {
  const stored = state.extraction?.lines;
  if (!stored?.length) return { state };
  // A closed upload, or one a PO was built from, is the evidence behind it: dates stay as read.
  const frozen =
    (state.status !== undefined && isTerminalDocIntelligenceStatus(state.status)) ||
    Boolean(state.linkedBusiness?.purchaseOrderId);
  const lines = frozen ? stored : linesInDocumentDateOrder(stored, state.extraction?.header);
  const unique = uniqueSourceLineNumbers(lines);
  let matching = state.matching;
  if (unique.changed && matching?.lines?.length) {
    const held = new Map<number, number>();
    for (const l of lines) held.set(l.sourceLineNumber, (held.get(l.sourceLineNumber) ?? 0) + 1);
    const rowsFor = new Map<number, Array<{ sourceLineNumber: number }>>();
    for (const ml of matching.lines) rowsFor.set(ml.sourceLineNumber, [...(rowsFor.get(ml.sourceLineNumber) ?? []), ml]);
    const seen = new Map<number, number>();
    const done = new Set<number>();
    const out: Array<{ sourceLineNumber: number }> = [];
    for (const ml of matching.lines) {
      const n = ml.sourceLineNumber;
      const k = held.get(n) ?? 0;
      if (k <= 1) {
        const occurrence = seen.get(n) ?? 0;
        seen.set(n, occurrence + 1);
        const to = unique.renumber(n, occurrence);
        out.push(to === n ? ml : { ...ml, sourceLineNumber: to });
        continue;
      }
      // Several extraction rows held this number: which row a match belonged to is unknown.
      if (done.has(n)) continue;
      done.add(n);
      const rows = rowsFor.get(n)! as unknown as DocLineMatchResult[];
      const agree = rows.length >= k && rows.every(
        (r) =>
          r.status === rows[0]!.status &&
          r.localProductId === rows[0]!.localProductId &&
          (r.selectedPurchaseUomId ?? null) === (rows[0]!.selectedPurchaseUomId ?? null),
      );
      for (let occurrence = 0; occurrence < k; occurrence++) {
        const to = unique.renumber(n, occurrence);
        out.push(
          (agree
            ? { ...rows[0]!, sourceLineNumber: to }
            : unresolvedCollisionRow(rows[0]!, to)) as unknown as { sourceLineNumber: number },
        );
      }
    }
    matching = { ...matching, lines: out as typeof matching.lines };
  }
  if (matching?.lines?.length) {
    const reconciled = reconcileMatchingRowsToExtraction(
      matching.lines as unknown as DocLineMatchResult[],
      unique.lines,
    );
    if (reconciled.length !== matching.lines.length) {
      matching = { ...matching, lines: reconciled as unknown as typeof matching.lines };
    }
  }
  return {
    state: {
      ...state,
      ...(matching !== state.matching ? { matching } : {}),
      extraction: { ...state.extraction, lines: unique.lines.map((l) => normalizeLineProposedLots(l)) },
    },
  };
}

export function splitLinesByProposedLots(
  lines: DocIntelligenceExtractedLine[],
): DocIntelligenceExtractedLine[] {
  const out: DocIntelligenceExtractedLine[] = [];
  let n = 1;
  for (const raw of lines) {
    const line = normalizeLineProposedLots(raw);
    const lots = line.proposedLots ?? [];
    // Split only when every lot carries an explicit quantity that sums to the line.
    if (lots.length <= 1 || !proposedLotQuantityAllocation(line.quantity, lots).balanced) {
      out.push({
        ...line,
        sourceLineNumber: n,
        quantity: lots.length === 1 ? (lots[0]?.quantity ?? line.quantity) : line.quantity,
        uom: lots.length === 1 ? (lots[0]?.uom ?? line.uom) : line.uom,
        proposedLots: line.proposedLots,
      });
      n += 1;
      continue;
    }
    for (const lot of lots) {
      out.push(
        normalizeLineProposedLots({
          ...line,
          sourceLineNumber: n,
          quantity: lot.quantity,
          uom: lot.uom ?? line.uom,
          proposedLots: [lot],
          raw: { ...(line.raw ?? {}), lotSplitOf: line.sourceLineNumber },
        }),
      );
      n += 1;
    }
  }
  return out;
}
