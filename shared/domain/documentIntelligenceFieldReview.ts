/**
 * Independent verification of invoice-line fields.
 * A verification applies to one field and to the value the operator saw.
 * Original OCR evidence in `raw` is never changed by verification.
 */
import type {
  DocIntelligenceExtractedLine,
  DocIntelligenceProposedLot,
} from './documentIntelligenceSsot.js';
import { docIntDateChoices, docIntIsCalendarDate } from './documentIntelligenceDate.js';

export const DOCINT_VERIFY_FIELDS = [
  'description',
  'quantity',
  'unit',
  'unitPrice',
  'lineTotal',
  'batch',
  'expiry',
] as const;

export type DocIntVerifyField = (typeof DOCINT_VERIFY_FIELDS)[number];
export type DocIntValueBasis = 'printed' | 'computed' | 'unreadable' | 'conflict' | 'adjusted' | 'ambiguous' | 'entered' | 'missing';

export interface DocIntFieldVerification {
  /** Snapshot of the value (and its inputs, for computed values) when the operator decided. */
  value: string;
  verifiedBy: string;
  verifiedAt: string;
  basis: DocIntValueBasis;
  decision: 'verified' | 'left_blank';
}

export const DOCINT_FIELD_LABEL: Record<DocIntVerifyField, string> = {
  description: 'Product description',
  quantity: 'Quantity',
  unit: 'UoM',
  unitPrice: 'Unit cost',
  lineTotal: 'Amount',
  batch: 'Batch',
  expiry: 'Expiry',
};

export interface DocIntFieldReview {
  key: string;
  field: DocIntVerifyField;
  lotIndex: number | null;
  label: string;
  value: string | number | null;
  snapshot: string;
  basis: DocIntValueBasis;
  /** The field must be checked before the line is complete. */
  required: boolean;
  verified: boolean;
  leftBlank: boolean;
  unresolved: boolean;
  /** Plain business explanation; null when nothing needs attention. */
  message: string | null;
  canVerify: boolean;
  canLeaveBlank: boolean;
  verification: DocIntFieldVerification | null;
  /** Text read from the document, retained after an operator correction. */
  originalValue?: string | null;
  /** Dates the operator can choose when correcting an expiry. */
  choices?: string[];
}

export interface DocIntFieldReviewContext {
  trackExpiry?: boolean;
  uomCompatible?: boolean | null;
  matched?: boolean;
}

type Cell = {
  basis?: string;
  marks?: string[];
  originalText?: string | null;
  text?: string;
  value?: unknown;
  candidates?: Array<{ text?: string; confidence?: number; source?: string }>;
  reads?: Array<{ text?: string; confidence?: number; source?: string }>;
};
type Photo = {
  status?: string;
  reasons?: string[];
  description?: Cell;
  quantity?: Cell;
  unit?: Cell;
  unitPrice?: Cell;
  lineTotal?: Cell;
  batch?: Cell;
  expiry?: Cell;
};

const present = (v: unknown): boolean =>
  v !== null && v !== undefined && !(typeof v === 'string' && v.trim() === '') &&
  !(typeof v === 'number' && !Number.isFinite(v));

export function docIntPhotoData(line: Pick<DocIntelligenceExtractedLine, 'raw'> | null | undefined): Photo | null {
  const p = (line?.raw as { photoTable?: Photo } | undefined)?.photoTable;
  return p && (p.status === 'review' || p.status === 'confirmed') ? p : null;
}

const finiteOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * qty × price (less the line's discount, plus its tax) = the line amount, within the rounding the
 * printed figures allow. Null when the line lacks a quantity, price or amount.
 */
export function docIntLineAmountReconciles(
  l: Pick<DocIntelligenceExtractedLine, 'quantity' | 'unitPrice' | 'lineTotal' | 'discount' | 'taxAmount' | 'taxRate'>,
): boolean | null {
  const q = finiteOrNull(l.quantity);
  const p = finiteOrNull(l.unitPrice);
  const amount = finiteOrNull(l.lineTotal);
  if (q == null || p == null || amount == null) return null;
  const base = q * p;
  const discount = finiteOrNull(l.discount) ?? 0;
  const tax = finiteOrNull(l.taxAmount) ?? 0;
  const rate = finiteOrNull(l.taxRate);
  const readings = [base, base - discount, base + tax, base - discount + tax];
  if (rate != null) readings.push(base * (1 + rate / 100), (base - discount) * (1 + rate / 100));
  const tolerance =
    Math.abs(q) * (Number.isInteger(p) ? 0.5 : 0.005) + (Number.isInteger(amount) ? 0.5 : 0) + 0.01;
  return readings.some((r) => Math.abs(r - amount) <= tolerance);
}

export function docIntLotFieldKey(field: 'batch' | 'expiry', index: number): string {
  return index === 0 ? field : `${field}:${index}`;
}

function lotValue(lot: Partial<DocIntelligenceProposedLot> | undefined, field: 'batch' | 'expiry'): string | null {
  if (!lot) return null;
  if (field === 'batch') return present(lot.batchNumber) ? String(lot.batchNumber) : null;
  if (lot.operatorValues?.expiry === null) return null;
  if (present(lot.expiryDate)) return String(lot.expiryDate);
  if (lot.operatorValues?.expiry) return String(lot.operatorValues.expiry);
  return present(lot.originalExpiryText) ? String(lot.originalExpiryText) : null;
}

/** The current lot value was entered by an operator. */
export function docIntLotFieldEntered(
  lot: Partial<DocIntelligenceProposedLot> | null | undefined,
  field: 'batch' | 'expiry',
): boolean {
  const entered = lot?.operatorValues?.[field];
  if (entered === undefined) return false;
  return (entered ?? null) === lotValue(lot ?? undefined, field);
}

const nullableText = (v: unknown): string | null => (present(v) ? String(v) : null);

function basisFromCell(cell: Cell | undefined, value: unknown): DocIntValueBasis {
  switch (cell?.basis) {
    case 'derived':
    case 'computed':
      return 'computed';
    case 'conflict':
      return 'conflict';
    case 'ambiguous':
      return 'ambiguous';
    case 'corrected':
      return 'adjusted';
    case 'unreadable':
      return present(value) ? 'conflict' : 'unreadable';
    default:
      return present(value) ? 'printed' : 'missing';
  }
}

const lower = (s: string) => (s === 'UoM' ? s : s.charAt(0).toLowerCase() + s.slice(1));

/** Every field the operator can verify on this line. Batch and expiry appear only when relevant. */
export function docIntFieldReviews(
  line: DocIntelligenceExtractedLine | null | undefined,
  ctx: DocIntFieldReviewContext = {},
): DocIntFieldReview[] {
  if (!line) return [];
  const photo = docIntPhotoData(line);
  const photoReview = photo?.status === 'review';
  const reasons = photo?.reasons ?? [];
  const ambiguousRow = reasons.some((r) => /^ambiguous:/i.test(r));
  const mismatch = docIntLineAmountReconciles(line) === false;
  const out: DocIntFieldReview[] = [];

  const add = (
    key: string,
    field: DocIntVerifyField,
    lotIndex: number | null,
    label: string,
    value: string | number | null,
    cell: Cell | undefined,
  ) => {
    let basis = basisFromCell(cell, value);
    const edited = (line.editedReviewFields ?? []).includes(key);
    const hasValue = present(value);
    const crossed = (cell?.marks ?? []).length > 0;
    let required = false;
    let message: string | null = null;
    const name = DOCINT_FIELD_LABEL[field];

    if (basis === 'computed') {
      required = true;
      message = `${name} was calculated from the other values on this line.`;
    } else if (basis === 'conflict') {
      required = true;
      message = `Check the ${lower(name)}: the document readings disagree.`;
    } else if (basis === 'ambiguous') {
      required = true;
      message = `Check the ${lower(name)}: the date or value is ambiguous.`;
    } else if (basis === 'adjusted') {
      required = true;
      message = `Check the ${lower(name)}: it was adjusted to agree with the other values.`;
    } else if (basis === 'unreadable') {
      required = true;
      message = `Enter the ${lower(name)} from the original document.`;
    }

    if (field === 'description') {
      if (!hasValue) {
        required = true;
        message = 'Enter the product description.';
      } else if (photo) {
        // Agreement between quantity, price and amount says nothing about the product description.
        const description = String(value);
        const selected = cell?.candidates?.find((c) => c.text === description) ?? cell?.candidates?.[0];
        const confidence = selected?.confidence;
        const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
        const alternatives = (cell?.candidates ?? []).filter(
          (c) => c !== selected && (!selected?.source || !c.source || c.source !== selected.source),
        );
        const corroborated = alternatives.some(
          (c) => typeof c.text === 'string' && normalize(c.text) === normalize(description),
        );
        const lowConfidence =
          typeof confidence === 'number' &&
          (confidence < 70 || (confidence < 80 && !corroborated));
        const incomplete =
          /(?:\d\s*[x×]\s*\/?\s*$|\d\s*m!)/i.test(description) ||
          (description.match(/\(/g) ?? []).length !== (description.match(/\)/g) ?? []).length;
        if (photoReview && crossed) {
          required = true;
          message = 'Check the product description; handwriting crosses it on the document.';
        } else if (lowConfidence || incomplete) {
          required = true;
          message = 'Check the product description against the original document.';
        }
      }
    }

    if (field === 'quantity' || field === 'unitPrice' || field === 'lineTotal') {
      if (!hasValue && photo) {
        required = true;
        message = `Enter the ${lower(name)} from the original document.`;
      }
      if (mismatch || (photoReview && ambiguousRow)) {
        required = true;
        if (!message) {
          message = mismatch
            ? 'Quantity, unit cost and amount do not agree. Correct the wrong value.'
            : `Check the ${lower(name)}: more than one combination of values is possible.`;
        }
      }
      if (photoReview && crossed && !required) {
        required = true;
        message = `Check the ${lower(name)}; handwriting crosses it on the document.`;
      }
    }

    if (field === 'unit') {
      if (ctx.uomCompatible === false) {
        required = true;
        message = 'The document unit does not match the ERP product unit.';
      } else if (ctx.matched && ctx.uomCompatible === true && hasValue && basis === 'conflict') {
        // The matched catalogue product uses a compatible unit. The document field is still
        // not shown as verified unless the operator confirms it.
        required = false;
      } else if (!hasValue && !photo?.unit) {
        required = false;
      }
      if (!hasValue && photo?.unit && ctx.matched) {
        required = false;
      }
    }

    if ((field === 'batch' || field === 'expiry') && lotIndex != null) {
      const lot = line.proposedLots?.[lotIndex];
      const flags = lot?.flags ?? [];
      const expiryRequired = field === 'expiry' && Boolean(ctx.trackExpiry);
      if (!hasValue) {
        if (expiryRequired) {
          required = true;
          message = 'This product requires an expiry date. Enter it from the document or the product label.';
        } else {
          required = false;
          message = `${name} could not be read. You can enter it or leave it blank.`;
        }
      } else {
        const lotConflict =
          flags.includes('CONFLICTING') ||
          flags.includes('ASSOCIATION_AMBIGUOUS') ||
          flags.includes('UNREADABLE') ||
          Boolean(lot?.labelAssociationNeedsConfirm);
        const dateIssue =
          field === 'expiry' &&
          (flags.includes('AMBIGUOUS_DATE') ||
            flags.includes('INVALID_DATE') ||
            flags.includes('EXPIRED') ||
            flags.includes('MFG_AFTER_EXPIRY') ||
            flags.includes('MONTH_PRECISION'));
        if (dateIssue) {
          required = true;
          message = flags.includes('EXPIRED')
            ? 'This batch has expired. Check the expiry date.'
            : 'Check the expiry date against the original document.';
        } else if ((lotConflict || lot?.reviewStatus === 'NEEDS_CONFIRMATION') && !required) {
          // When the OCR cell itself was read clearly, a conflict on the other lot field
          // does not make this field uncertain.
          const other = field === 'batch' ? photo?.expiry : photo?.batch;
          const otherUncertain = !!other && other.basis != null && other.basis !== 'read';
          if (!(cell?.basis === 'read' && otherUncertain && !flags.includes('ASSOCIATION_AMBIGUOUS'))) {
            required = true;
            message = `Check the ${lower(name)} against the original document.`;
          }
        }
        if (field === 'expiry' && lot && !present(lot.expiryDate) && (flags.includes('AMBIGUOUS_DATE') || flags.includes('INVALID_DATE'))) {
          required = true;
        }
      }
    }

    const computedSnapshot = basis === 'computed';
    if (edited) {
      required = true;
      const dependentCalculation =
        basis === 'computed' && !(line.directReviewFields ?? []).includes(key);
      if (!dependentCalculation) {
        basis = hasValue ? 'entered' : basis === 'computed' ? 'missing' : basis;
      }
      message = dependentCalculation
        ? `${name} was calculated from the other values on this line. Check it again.`
        : hasValue
          ? `Confirm the corrected ${lower(name)}.`
          : `Enter the ${lower(name)}.`;
    }

    const enteredLot =
      (field === 'batch' || field === 'expiry') && lotIndex != null
        ? line.proposedLots?.[lotIndex]
        : undefined;
    const operatorLot =
      (field === 'batch' || field === 'expiry') && docIntLotFieldEntered(enteredLot, field);
    let operatorResolved = false;
    if (operatorLot && enteredLot) {
      const flags = enteredLot.flags ?? [];
      basis = hasValue ? 'entered' : 'missing';
      required = true;
      message = null;
      if (!hasValue) {
        if (field === 'expiry' && ctx.trackExpiry) {
          message = 'This product requires an expiry date. Enter it from the document or the product label.';
        }
      } else if (field === 'expiry' && (!enteredLot.expiryDate || !docIntIsCalendarDate(enteredLot.expiryDate)) &&
                 enteredLot.expiryPrecision !== 'MONTH') {
        message = 'Enter a valid expiry date.';
      } else if (field === 'expiry' && flags.includes('EXPIRED')) {
        message = 'This batch has expired. Check the expiry date.';
      } else if (field === 'expiry' && flags.includes('MFG_AFTER_EXPIRY')) {
        message = 'The expiry date is not after the manufacturing date. Check both dates.';
      } else if (field === 'expiry' && (flags.includes('AMBIGUOUS_DATE') || flags.includes('INVALID_DATE'))) {
        message = 'Check the expiry date against the original document.';
      } else if (field === 'expiry' && flags.includes('MONTH_PRECISION')) {
        message = 'Only the month was entered. Confirm the expiry or enter the full date.';
      } else {
        const batch = String(enteredLot.batchNumber ?? '').trim().toLowerCase();
        const duplicateConflict =
          flags.includes('CONFLICTING') &&
          Boolean(batch) &&
          (line.proposedLots ?? []).some(
            (other, i) =>
              i !== lotIndex &&
              String(other.batchNumber ?? '').trim().toLowerCase() === batch &&
              lotValue(other, 'expiry') !== lotValue(enteredLot, 'expiry'),
          );
        if (duplicateConflict) {
          message = 'The same batch has different expiry dates. Check the batch and expiry.';
        } else {
          operatorResolved = true;
        }
      }
    }

    let snapshotValue: unknown = hasValue ? value : null;
    if (computedSnapshot) {
      snapshotValue = {
        value: snapshotValue,
        quantity: field === 'quantity' ? undefined : line.quantity ?? null,
        unitPrice: field === 'unitPrice' ? undefined : line.unitPrice ?? null,
        lineTotal: field === 'lineTotal' ? undefined : line.lineTotal ?? null,
      };
    }
    if (lotIndex != null) {
      const lot = line.proposedLots?.[lotIndex];
      // Keep multi-batch verification tied to the batch it belongs to.
      if ((line.proposedLots?.length ?? 0) > 1 && field === 'expiry') {
        snapshotValue = { value: snapshotValue, batch: lot?.batchNumber ?? null };
      }
    }
    const snapshot = JSON.stringify(snapshotValue);
    const stored = line.fieldVerifications?.[key];
    const current = stored && stored.value === snapshot ? stored : null;

    let canVerify = hasValue;
    if (field === 'expiry' && lotIndex != null) {
      const lot = line.proposedLots?.[lotIndex];
      if (
        lot &&
        ((lot.flags ?? []).includes('AMBIGUOUS_DATE') ||
          (lot.flags ?? []).includes('INVALID_DATE') ||
          (!present(lot.expiryDate) && lot.expiryPrecision !== 'MONTH') ||
          (present(lot.expiryDate) && !docIntIsCalendarDate(lot.expiryDate)))
      ) {
        canVerify = false;
      }
    }
    const canLeaveBlank =
      !hasValue &&
      ((field === 'batch') ||
        (field === 'expiry' && !ctx.trackExpiry) ||
        (field === 'unit' && Boolean(ctx.matched)));

    // Saving an explicit batch or expiry correction is the operator's decision for that field.
    const removedLot =
      (field === 'batch' || field === 'expiry') &&
      Boolean(line.operatorLotsEdited) &&
      !(line.proposedLots ?? []).length;
    if (removedLot) {
      basis = 'missing';
      required = field === 'expiry' && Boolean(ctx.trackExpiry);
      message = required
        ? 'This product requires an expiry date. Enter it from the document or the product label.'
        : null;
    }
    const verified = (current?.decision === 'verified' || operatorResolved) && canVerify;
    const leftBlank =
      (current?.decision === 'left_blank' || ((operatorLot || removedLot) && !hasValue)) &&
      !hasValue &&
      canLeaveBlank;
    const lotForEvidence =
      (field === 'batch' || field === 'expiry') && lotIndex != null ? line.proposedLots?.[lotIndex] : undefined;
    const originalValue =
      field === 'expiry'
        ? nullableText(cell?.originalText) ?? nullableText(lotForEvidence?.originalExpiryText)
        : field === 'batch'
          ? nullableText(cell?.originalText)
          : null;
    out.push({
      ...(field === 'batch' || field === 'expiry' ? { originalValue } : {}),
      ...(field === 'expiry'
        ? {
            choices: docIntDateChoices([
              lotForEvidence?.expiryDate,
              lotForEvidence?.originalExpiryText,
              cell?.originalText,
              cell?.value,
              ...(cell?.reads ?? []).map((r) => r.text),
              ...(cell?.candidates ?? []).map((c) => c.text),
            ]),
          }
        : {}),
      key,
      field,
      lotIndex,
      label,
      value: hasValue ? value : null,
      snapshot,
      basis,
      required,
      verified,
      leftBlank,
      unresolved: required && !verified && !leftBlank,
      message,
      canVerify,
      canLeaveBlank,
      verification: verified || leftBlank ? current : null,
    });
  };

  const scalar = (v: unknown): string | number | null =>
    present(v) ? (typeof v === 'number' ? v : String(v)) : null;

  add('description', 'description', null, DOCINT_FIELD_LABEL.description, scalar(line.description), photo?.description);
  add('quantity', 'quantity', null, DOCINT_FIELD_LABEL.quantity, scalar(line.quantity), photo?.quantity);
  add('unit', 'unit', null, DOCINT_FIELD_LABEL.unit, scalar(line.uom), photo?.unit);
  add('unitPrice', 'unitPrice', null, DOCINT_FIELD_LABEL.unitPrice, scalar(line.unitPrice), photo?.unitPrice);
  add('lineTotal', 'lineTotal', null, DOCINT_FIELD_LABEL.lineTotal, scalar(line.lineTotal), photo?.lineTotal);

  const lots = line.proposedLots ?? [];
  lots.forEach((lot, i) => {
    for (const field of ['batch', 'expiry'] as const) {
      const value = lotValue(lot, field);
      const cell = i === 0 ? photo?.[field] : undefined;
      const flags = lot.flags ?? [];
      const signal =
        present(value) ||
        !!cell ||
        lot.operatorValues?.[field] !== undefined ||
        (field === 'batch' && flags.includes('MISSING_BATCH') && !!photo?.batch) ||
        (field === 'expiry' && (Boolean(ctx.trackExpiry) || flags.includes('AMBIGUOUS_DATE') || flags.includes('INVALID_DATE')));
      if (!signal) continue;
      const label = lots.length > 1 ? `${DOCINT_FIELD_LABEL[field]} ${i + 1}` : DOCINT_FIELD_LABEL[field];
      add(docIntLotFieldKey(field, i), field, i, label, value, cell);
    }
  });

  // OCR may record an unreadable batch/expiry without storing a proposed lot.
  for (const field of ['batch', 'expiry'] as const) {
    if (out.some((f) => f.field === field)) continue;
    const cell = photo?.[field];
    if (cell || (field === 'expiry' && ctx.trackExpiry)) {
      const before = out.length;
      add(field, field, 0, DOCINT_FIELD_LABEL[field], null, cell);
      if (out.length === before) continue;
    }
  }

  // A review line must still be checked even if older evidence does not identify a field.
  if (photoReview && !out.some((f) => f.required)) {
    for (const f of out) {
      if (f.field === 'quantity' || f.field === 'unitPrice' || f.field === 'lineTotal') {
        f.required = true;
        f.unresolved = !f.verified;
        f.message = `Check the ${lower(DOCINT_FIELD_LABEL[f.field])} against the original document.`;
      }
    }
  }
  return out;
}

/** Whether this line still blocks the document because its scanned values need checking. */
export function docIntLineNeedsFieldReview(
  line: DocIntelligenceExtractedLine,
  ctx: DocIntFieldReviewContext = {},
): boolean {
  const reviews = docIntFieldReviews(line, ctx);
  const photo = docIntPhotoData(line);
  if (photo?.status === 'review') {
    if (reviews.some((f) => f.unresolved)) return true;
    return false;
  }
  // Numeric agreement does not establish the description, batch or expiry.
  // Missing expiry remains a receiving check; do not require the operator to invent a value.
  if (
    photo?.status === 'confirmed' &&
    reviews.some(
      (f) =>
        f.unresolved &&
        (f.field === 'description' ||
          ((f.field === 'batch' || f.field === 'expiry') && present(f.value)) ||
          ((f.field === 'unit' || f.field === 'quantity' || f.field === 'unitPrice' || f.field === 'lineTotal') &&
            ctx.matched)),
    )
  ) {
    return true;
  }
  // Other lines: block only when a previously verified or edited field changed, or when an
  // operator started field verification and left required fields open.
  if ((line.editedReviewFields ?? []).length > 0 || line.fieldVerifications) {
    return reviews.some((f) => f.unresolved && (
      (line.editedReviewFields ?? []).includes(f.key) ||
      Boolean(line.fieldVerifications?.[f.key]) ||
      f.basis === 'computed'
    ));
  }
  return false;
}

export function docIntReviewContext(
  state: { matching?: { lines?: Array<{ sourceLineNumber: number; localProductId: string | null; uomCompatible: boolean | null; candidates?: Array<{ productId?: string; trackExpiry?: boolean }> }> } | null },
  sourceLineNumber: number,
): DocIntFieldReviewContext {
  const m = state.matching?.lines?.find((l) => Number(l.sourceLineNumber) === Number(sourceLineNumber));
  const product = m?.localProductId ? m.candidates?.find((c) => c.productId === m.localProductId) : undefined;
  return {
    trackExpiry: Boolean(product?.trackExpiry),
    uomCompatible: m?.uomCompatible ?? null,
    matched: Boolean(m?.localProductId),
  };
}

/** Map a corrected extraction field to the verification keys it invalidates. */
export function docIntVerificationKeysForCorrection(field: string): string[] {
  switch (field) {
    case 'description':
      return ['description'];
    case 'quantity':
      return ['quantity'];
    case 'uom':
      return ['unit'];
    case 'unitPrice':
      return ['unitPrice'];
    case 'lineTotal':
      return ['lineTotal'];
    default:
      return [];
  }
}
