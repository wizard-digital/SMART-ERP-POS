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
import type {
  DocIntelligenceExtractedLine,
  DocIntelligenceProposedLot,
  DocLotFlag,
  DocLotReviewStatus,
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
      (lot?.originalExpiryText && String(lot.originalExpiryText).trim()),
  );
  const hasMfg = Boolean(
    (lot?.manufacturingDate && String(lot.manufacturingDate).trim()) ||
      (lot?.originalMfgText && String(lot.originalMfgText).trim()),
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

export function splitLinesByProposedLots(
  lines: DocIntelligenceExtractedLine[],
): DocIntelligenceExtractedLine[] {
  const out: DocIntelligenceExtractedLine[] = [];
  let n = 1;
  for (const line of lines) {
    const lots = line.proposedLots ?? [];
    if (lots.length <= 1) {
      out.push({
        ...line,
        sourceLineNumber: n,
        quantity: lots[0]?.quantity ?? line.quantity,
        uom: lots[0]?.uom ?? line.uom,
        proposedLots: lots.length === 1 ? lots : lots,
      });
      n += 1;
      continue;
    }
    for (const lot of lots) {
      out.push({
        ...line,
        sourceLineNumber: n,
        quantity: lot.quantity ?? line.quantity,
        uom: lot.uom ?? line.uom,
        proposedLots: [lot],
        raw: { ...(line.raw ?? {}), lotSplitOf: line.sourceLineNumber },
      });
      n += 1;
    }
  }
  return out;
}
