/**
 * Operator corrections of batch, expiry and manufacturing dates.
 * The current value and the original document text are stored separately.
 */
import type {
  DocIntelligenceCorrection,
  DocIntelligenceExtractedHeader,
  DocIntelligenceExtractedLine,
  DocIntelligenceProposedLot,
  DocIntelligenceState,
  DocLotFlag,
} from './documentIntelligenceSsot.js';
import { docIntIsCalendarDate } from './documentIntelligenceDate.js';
import { docIntPhotoData } from './documentIntelligenceFieldReview.js';
import {
  detectedLotSignals,
  emptyProposedLot,
  interpretLotDate,
  normalizeProposedLots,
} from './documentIntelligenceLotSsot.js';

type Lot = DocIntelligenceProposedLot;
type PartialLot = Partial<Lot>;
export type DocIntLotField = 'batch' | 'expiry' | 'manufacturing';

/** Explicit edits sent by the batch editor. Never stored. */
export type DocIntSentLot = PartialLot & {
  lotEdits?: Partial<Record<DocIntLotField, string>>;
};

const txt = (v: unknown): string => (v == null ? '' : String(v).trim());
const nullable = (v: unknown): string | null => txt(v) || null;

export function docIntLotCurrentValue(lot: PartialLot | null | undefined, field: DocIntLotField): string | null {
  if (!lot) return null;
  if (field === 'batch') return nullable(lot.batchNumber);
  if (field === 'manufacturing') {
    if (lot.operatorValues?.manufacturing === null) return null;
    if (!lot.manufacturingDate && lot.operatorValues?.manufacturing) return lot.operatorValues.manufacturing;
    return nullable(lot.manufacturingDate) ?? nullable(lot.originalMfgText);
  }
  if (lot.operatorValues?.expiry === null) return null;
  if (!lot.expiryDate && lot.expiryPrecision === 'MONTH' && lot.operatorValues?.expiry) {
    return lot.operatorValues.expiry;
  }
  return nullable(lot.expiryDate) ?? nullable(lot.originalExpiryText);
}

/** Parse a date the operator typed. Ambiguous or impossible dates are rejected, never guessed. */
export function docIntParseOperatorDate(
  raw: unknown,
  label: string,
  allowMonth = false,
): { value: string | null; precision: 'DAY' | 'MONTH' | 'UNKNOWN' } {
  if (raw == null || (typeof raw === 'string' && !raw.trim())) return { value: null, precision: 'UNKNOWN' };
  if (typeof raw !== 'string') throw new Error(`${label} must be a date (YYYY-MM-DD)`);
  const s = raw.trim();
  if (s.length > 100) throw new Error(`${label} is too long`);
  const parsed = interpretLotDate(s);
  if (parsed?.precision === 'DAY' && !parsed.ambiguous && !parsed.invalid && docIntIsCalendarDate(parsed.iso)) {
    return { value: parsed.iso, precision: 'DAY' };
  }
  if (allowMonth && parsed?.precision === 'MONTH' && !parsed.invalid) {
    return { value: s, precision: 'MONTH' };
  }
  if (parsed?.ambiguous && /^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}$/.test(s)) {
    throw new Error(`${label} "${s}" is ambiguous. Enter the date as YYYY-MM-DD.`);
  }
  throw new Error(`${label} "${s}" is not a valid date. Enter a date as YYYY-MM-DD.`);
}

function removeFlags(flags: Set<DocLotFlag>, ...remove: DocLotFlag[]) {
  for (const f of remove) flags.delete(f);
}

function setReviewStatus(lot: Lot): Lot {
  if (lot.reviewStatus === 'UNREADABLE' && lot.flags.includes('UNREADABLE')) return lot;
  const pending = lot.flags.some((f) =>
    [
      'AMBIGUOUS_DATE',
      'INVALID_DATE',
      'MONTH_PRECISION',
      'EXPIRED',
      'MFG_AFTER_EXPIRY',
      'CONFLICTING',
      'ASSOCIATION_AMBIGUOUS',
      'UNREADABLE',
    ].includes(f),
  );
  return {
    ...lot,
    reviewStatus: pending || lot.labelAssociationNeedsConfirm ? 'NEEDS_CONFIRMATION' : 'CONFIRMED',
  };
}

/** Apply one operator value to one lot, leaving the other fields and the original text intact. */
export function docIntApplyLotField(
  line: DocIntelligenceExtractedLine,
  source: PartialLot | undefined,
  index: number,
  field: DocIntLotField,
  raw: unknown,
  asOf: string,
): Lot {
  const lot: Lot = emptyProposedLot({ ...(source ?? {}) });
  const flags = new Set<DocLotFlag>(lot.flags ?? []);
  const operatorValues = { ...(lot.operatorValues ?? {}) };
  const photo = index === 0 ? docIntPhotoData(line) : null;

  if (field === 'batch') {
    if (raw != null && typeof raw !== 'string' && typeof raw !== 'number') {
      throw new Error('Batch must be text');
    }
    const value = nullable(raw);
    if (value && value.length > 100) throw new Error('Batch is too long');
    lot.batchNumber = value;
    operatorValues.batch = value;
    flags.delete('MISSING_BATCH');
  } else if (field === 'expiry') {
    const parsed = docIntParseOperatorDate(raw, 'Expiry', true);
    removeFlags(flags, 'AMBIGUOUS_DATE', 'MONTH_PRECISION', 'EXPIRED', 'MFG_AFTER_EXPIRY', 'MISSING_EXPIRY');
    lot.expiryDate = parsed.precision === 'DAY' ? parsed.value : null;
    lot.expiryPrecision = parsed.precision;
    operatorValues.expiry = parsed.value;
    if (parsed.precision === 'MONTH') {
      flags.add('MONTH_PRECISION');
    }
    if (!parsed.value) flags.add('MISSING_EXPIRY');

    const mfg = interpretLotDate(lot.originalMfgText);
    const mfgInvalid =
      operatorValues.manufacturing === undefined && Boolean(mfg?.invalid && lot.originalMfgText);
    if (!mfgInvalid) flags.delete('INVALID_DATE');
    const mfgAmbiguous =
      operatorValues.manufacturing === undefined && !lot.manufacturingDate && Boolean(mfg?.ambiguous);
    if (mfgAmbiguous) flags.add('AMBIGUOUS_DATE');
  } else {
    const parsed = docIntParseOperatorDate(raw, 'Manufacturing date', true);
    lot.manufacturingDate = parsed.precision === 'DAY' ? parsed.value : null;
    operatorValues.manufacturing = parsed.value;
    flags.delete('MFG_AFTER_EXPIRY');
    const exp = interpretLotDate(lot.originalExpiryText);
    if (operatorValues.expiry !== undefined || !exp?.invalid) flags.delete('INVALID_DATE');
    if (operatorValues.expiry !== undefined || !exp?.ambiguous || lot.expiryDate) {
      flags.delete('AMBIGUOUS_DATE');
    }
  }

  lot.operatorValues = operatorValues;

  if (flags.has('UNREADABLE') || lot.reviewStatus === 'UNREADABLE') {
    if (lot.batchNumber || lot.expiryDate || lot.expiryPrecision === 'MONTH' || lot.manufacturingDate) {
      flags.delete('UNREADABLE');
      lot.reviewStatus = 'EXTRACTED';
    }
  }

  // A conflict shared by batch and expiry ends when every conflicting field has an operator value.
  const resolved = (f: 'batch' | 'expiry') => operatorValues[f] !== undefined;
  if (flags.has('CONFLICTING')) {
    const batchConflict = photo?.batch?.basis != null && photo.batch.basis !== 'read';
    const expiryConflict = photo?.expiry?.basis != null && photo.expiry.basis !== 'read';
    const batch = txt(lot.batchNumber).toLowerCase();
    const duplicate =
      Boolean(batch) &&
      (line.proposedLots ?? []).some(
        (other, i) =>
          i !== index &&
          txt(other.batchNumber).toLowerCase() === batch &&
          docIntLotCurrentValue(other, 'expiry') !== docIntLotCurrentValue(lot, 'expiry'),
      );
    const remaining =
      duplicate ||
      (batchConflict && !resolved('batch')) ||
      (expiryConflict && !resolved('expiry')) ||
      (!batchConflict && !expiryConflict && !(resolved('batch') && resolved('expiry')));
    if (!remaining) flags.delete('CONFLICTING');
  }

  if (field !== 'manufacturing' && resolved('batch') && resolved('expiry')) {
    flags.delete('ASSOCIATION_AMBIGUOUS');
    if (lot.labelAssociationNeedsConfirm) lot.labelAssociationNeedsConfirm = false;
  }

  if (lot.expiryDate) {
    if (field === 'expiry' && lot.expiryDate < asOf) flags.add('EXPIRED');
    if (lot.manufacturingDate && lot.expiryDate <= lot.manufacturingDate) flags.add('MFG_AFTER_EXPIRY');
  }

  // The inferred-order marker describes a machine reading.
  if (field === 'expiry' && flags.has('DATE_ORDER_INFERRED')) {
    const mfgInferred =
      operatorValues.manufacturing === undefined &&
      Boolean(lot.manufacturingDate) &&
      Boolean(interpretLotDate(lot.originalMfgText)?.ambiguous);
    if (!mfgInferred) flags.delete('DATE_ORDER_INFERRED');
  }

  lot.flags = [...flags];
  return setReviewStatus(lot);
}

function meaningful(lot: PartialLot): boolean {
  return detectedLotSignals(lot).detected;
}

function finish(line: DocIntelligenceExtractedLine, lots: Lot[]): Lot[] {
  const normalized = normalizeProposedLots(lots, line);
  const expected = lots.filter(meaningful).length;
  if (normalized.length < expected) {
    throw new Error(
      'Two batches on this line would be combined or lost. Use different batch numbers or expiry dates, or clear the duplicate batch.',
    );
  }
  return normalized;
}

export interface DocIntLotFieldCorrection {
  field: 'batch' | 'expiry';
  lotIndex: number;
  value: string | null;
  expected?: string;
}

/** Correct exactly one batch or expiry field. */
export function docIntCorrectLotField(
  line: DocIntelligenceExtractedLine,
  request: DocIntLotFieldCorrection,
  asOf: string,
): Lot[] {
  const lots: Lot[] = (line.proposedLots ?? []).map((l) => ({ ...l }));
  const i = request.lotIndex;
  if (i > lots.length || (i === lots.length && !(i === 0 && lots.length === 0))) {
    throw new Error('This batch is no longer on the line. Check the current values.');
  }
  const next = docIntApplyLotField(line, lots[i], i, request.field, request.value, asOf);
  if (i === lots.length) {
    next.quantity = line.quantity ?? null;
    next.uom = line.uom ?? null;
    const original = docIntPhotoData(line)?.expiry?.originalText;
    if (original) {
      next.originalExpiryText = original;
      // The line had no current expiry. Keep the document text as evidence only.
      if (request.field !== 'expiry') {
        next.operatorValues = { ...(next.operatorValues ?? {}), expiry: null };
        if (!next.flags.includes('MISSING_EXPIRY')) next.flags = [...next.flags, 'MISSING_EXPIRY'];
      }
    }
    lots.push(next);
  } else {
    lots[i] = next;
  }
  return finish(line, lots);
}

function changedValue(
  old: Lot,
  sent: DocIntSentLot,
  field: DocIntLotField,
): { changed: boolean; value: unknown } {
  if (sent.lotEdits && Object.prototype.hasOwnProperty.call(sent.lotEdits, field)) {
    return { changed: true, value: sent.lotEdits[field] ?? '' };
  }
  if (field === 'batch') {
    if (!Object.prototype.hasOwnProperty.call(sent, 'batchNumber')) return { changed: false, value: null };
    return { changed: txt(sent.batchNumber) !== txt(old.batchNumber), value: sent.batchNumber ?? '' };
  }
  const dateKey = field === 'expiry' ? 'expiryDate' : 'manufacturingDate';
  const textKey = field === 'expiry' ? 'originalExpiryText' : 'originalMfgText';
  const hasDate = Object.prototype.hasOwnProperty.call(sent, dateKey);
  const hasText = Object.prototype.hasOwnProperty.call(sent, textKey);
  const oldDate = txt(old[dateKey]);
  const newDate = hasDate ? txt(sent[dateKey]) : oldDate;
  const oldText = txt(old[textKey]);
  const newText = hasText ? txt(sent[textKey]) : oldText;

  if (newDate !== oldDate) {
    if (newDate) return { changed: true, value: newDate };
    // Older screens wrote the typed value into both fields.
    return { changed: true, value: newText !== oldText ? newText : '' };
  }
  if (newText !== oldText) {
    // Older screens changed the original text when the operator typed a date.
    return { changed: true, value: newText };
  }
  return { changed: false, value: null };
}

/**
 * Save the batch editor against the lots stored on the server.
 * Fields the operator did not change keep their stored values.
 */
export function docIntCorrectLots(
  line: DocIntelligenceExtractedLine,
  sent: ReadonlyArray<DocIntSentLot>,
  asOf: string,
  automatic = false,
): Lot[] {
  const stored = line.proposedLots ?? [];
  const result: Lot[] = [];

  sent.forEach((raw, i) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Each batch must be an object');
    const old = stored[i];
    let lot: Lot;
    if (old) {
      lot = { ...old, flags: [...(old.flags ?? [])] };
    } else {
      const { lotEdits: _edits, operatorValues: _operator, ...clean } = raw;
      void _edits;
      void _operator;
      lot = emptyProposedLot({
        ...clean,
        batchNumber: null,
        expiryDate: null,
        manufacturingDate: null,
        expiryPrecision: 'UNKNOWN',
        originalExpiryText: automatic ? clean.originalExpiryText ?? null : null,
        originalMfgText: automatic ? clean.originalMfgText ?? null : null,
        flags: [],
        reviewStatus: 'EXTRACTED',
      });
    }

    for (const field of ['batch', 'expiry', 'manufacturing'] as const) {
      let change: { changed: boolean; value: unknown };
      if (old) {
        change = changedValue(old, raw, field);
      } else {
        const explicit = raw.lotEdits?.[field];
        const value =
          explicit !== undefined
            ? explicit
            : field === 'batch'
              ? raw.batchNumber
              : field === 'expiry'
                ? raw.expiryDate || raw.originalExpiryText
                : raw.manufacturingDate || raw.originalMfgText;
        change = { changed: Boolean(txt(value)), value: value ?? '' };
      }
      if (!change.changed) continue;

      if (automatic) {
        if (field === 'expiry' && lot.operatorValues?.expiry === undefined) {
          const parsed = interpretLotDate(txt(change.value));
          if (parsed?.iso && !parsed.ambiguous && !parsed.invalid) {
            lot.expiryDate = parsed.iso;
            lot.expiryPrecision = 'DAY';
            lot.originalExpiryText = lot.originalExpiryText || raw.originalExpiryText || parsed.iso;
            lot.flags = lot.flags.filter((f) => f !== 'MISSING_EXPIRY');
          }
        }
        continue;
      }

      // Repeating an already saved operator value is not another correction.
      if (old && old.operatorValues?.[field] !== undefined) {
        try {
          const candidate =
            field === 'batch'
              ? nullable(change.value)
              : docIntParseOperatorDate(change.value, field === 'expiry' ? 'Expiry' : 'Manufacturing date', true).value;
          if (candidate === old.operatorValues[field] && candidate === docIntLotCurrentValue(old, field)) continue;
        } catch {
          // The validation below reports the invalid value.
        }
      }

      lot = docIntApplyLotField({ ...line, proposedLots: stored }, lot, i, field, change.value, asOf);
    }

    if (!automatic && !old && i === 0 && stored.length === 0 && line.operatorLotsEdited) {
      const original = docIntPhotoData(line)?.expiry?.originalText;
      if (original) {
        lot.originalExpiryText = original;
        if (lot.operatorValues?.expiry === undefined) {
          lot.operatorValues = { ...(lot.operatorValues ?? {}), expiry: null };
          if (!lot.flags.includes('MISSING_EXPIRY')) lot.flags = [...lot.flags, 'MISSING_EXPIRY'];
        }
      }
    }

    if (!automatic) {
      if (Object.prototype.hasOwnProperty.call(raw, 'quantity')) lot.quantity = raw.quantity ?? null;
      if (raw.uom !== undefined && raw.uom !== null) lot.uom = raw.uom;
    }
    result.push(lot);
  });

  if (automatic) return normalizeProposedLots(result, line);
  return finish(line, result);
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function lineIndexFor(state: DocIntelligenceState, path: string): { index: number; field: string } | null {
  const m = /^(lineNo|lines)\.(\d+)\.(proposedLots|lotFieldCorrection)$/.exec(path);
  if (!m) return null;
  const lines = state.extraction?.lines ?? [];
  const index =
    m[1] === 'lines' ? Number(m[2]) : lines.findIndex((l) => Number(l.sourceLineNumber) === Number(m[2]));
  return index >= 0 && index < lines.length ? { index, field: m[3]! } : null;
}

function matchLot(list: ReadonlyArray<PartialLot>, lot: PartialLot, preferred: number): number {
  const p = list[preferred];
  if (
    p &&
    (txt(p.batchNumber) === txt(lot.batchNumber) ||
      (docIntLotCurrentValue(p, 'expiry') != null &&
        docIntLotCurrentValue(p, 'expiry') === docIntLotCurrentValue(lot, 'expiry')))
  ) {
    return preferred;
  }
  const byBatch = txt(lot.batchNumber)
    ? list.findIndex((l) => txt(l.batchNumber) === txt(lot.batchNumber))
    : -1;
  if (byBatch >= 0) return byBatch;
  if (list.length === 1) return 0;
  return p ? preferred : -1;
}

/**
 * Recover operator decisions from correction history written before lots recorded them.
 * Pure and idempotent. Closed documents are handled by the caller.
 */
export function docIntRestoreLotCorrections(state: DocIntelligenceState): DocIntelligenceState {
  if (!state.extraction || !state.corrections?.length) return state;
  let next = state;
  const ensure = () => {
    if (next === state) next = { ...state, extraction: { ...state.extraction!, lines: [...state.extraction!.lines] } };
    return next.extraction!;
  };

  const lines = state.extraction.lines ?? [];
  lines.forEach((line, index) => {
    const history: Array<{ c: DocIntelligenceCorrection; field: string }> = [];
    state.corrections.forEach((c, ci) => {
      if (ci < (line.lotCorrectionOffset ?? 0)) return;
      const at = lineIndexFor(state, c.path);
      if (at && at.index === index) history.push({ c, field: at.field });
    });
    if (!history.length) return;

    // Current corrections record operator decisions directly on each lot.
    if (line.operatorLotsEdited) return;
    // Only legacy whole-lot corrections need reconstruction.
    if (!history.some((h) => h.field === 'proposedLots' && h.c.reason !== 'lot-auto')) return;

    const current = line.proposedLots ?? [];
    const lots = current.map((l) => ({ ...l }));
    let changed = false;
    let editedLine = Boolean(line.operatorLotsEdited);

    type Decision = {
      field: DocIntLotField;
      value: string | null;
      lot: PartialLot;
      index: number;
      original?: string | null;
    };
    const decisions: Decision[] = [];
    const originals = new Map<string, string | null>();

    for (const { c } of history) {
      if (c.reason === 'lot-auto') continue;
      const prev = Array.isArray(c.previousValue) ? (c.previousValue as PartialLot[]) : [];
      const after = Array.isArray(c.newValue) ? (c.newValue as PartialLot[]) : [];
      if (!Array.isArray(c.newValue)) continue;

      after.forEach((n, i) => {
        if (!n || typeof n !== 'object') return;
        const pi = prev.length ? matchLot(prev, n, i) : -1;
        const p = pi >= 0 ? prev[pi] : undefined;
        for (const field of ['batch', 'expiry', 'manufacturing'] as const) {
          const before = docIntLotCurrentValue(p, field);
          const value = docIntLotCurrentValue(n, field);
          const originalKey = field === 'expiry' ? 'originalExpiryText' : field === 'manufacturing' ? 'originalMfgText' : null;
          const key = `${i}:${field}`;
          if (originalKey && p && !originals.has(key)) originals.set(key, p[originalKey] ?? null);
          if (before === value) continue;
          editedLine = true;
          decisions.push({
            field,
            value,
            lot: n,
            index: i,
            ...(originalKey ? { original: originals.get(key) ?? null } : {}),
          });
        }
      });
      if (after.length < prev.length) editedLine = true;
    }

    // The latest decision for a lot field wins.
    for (const d of decisions) {
      let ci = matchLot(lots, d.lot, d.index);
      if (ci < 0) continue;
      // Prefer a current lot that still holds the value the operator entered.
      if (docIntLotCurrentValue(lots[ci], d.field) !== d.value) {
        const alternatives = lots
          .map((l, i) => ({ l, i }))
          .filter(({ l }) => docIntLotCurrentValue(l, d.field) === d.value);
        if (alternatives.length === 1) ci = alternatives[0]!.i;
        else continue;
      }
      const lot = lots[ci]!;
      if (lot.operatorValues?.[d.field] !== undefined) continue;

      // Ignore a decision superseded by a later change to the same field.
      const later = decisions.slice(decisions.indexOf(d) + 1).some(
        (x) => x.field === d.field && (x.index === d.index || matchLot(lots, x.lot, x.index) === ci) && x.value !== d.value,
      );
      if (later) continue;

      if (d.field === 'expiry' && d.value != null) {
        const parsed = interpretLotDate(d.value);
        if (!parsed || parsed.ambiguous || parsed.invalid) continue;
        if (parsed.precision === 'DAY' && !docIntIsCalendarDate(parsed.iso)) continue;
      }

      const updated: Lot = {
        ...lot,
        operatorValues: { ...(lot.operatorValues ?? {}), [d.field]: d.value },
        flags: [...(lot.flags ?? [])],
      };
      if (d.field === 'expiry') {
        if (d.original !== undefined && d.original !== null && txt(updated.originalExpiryText) === txt(d.value)) {
          updated.originalExpiryText = d.original;
        }
        updated.flags = updated.flags.filter(
          (f) => f !== 'AMBIGUOUS_DATE' && f !== 'INVALID_DATE' && f !== 'DATE_ORDER_INFERRED',
        );
      } else if (d.field === 'manufacturing') {
        if (d.original !== undefined && d.original !== null && txt(updated.originalMfgText) === txt(d.value)) {
          updated.originalMfgText = d.original;
        }
      }
      lots[ci] = updated;
      changed = true;
    }

    if (changed || editedLine !== Boolean(line.operatorLotsEdited)) {
      ensure().lines[index] = {
        ...line,
        ...(current.length ? { proposedLots: lots } : {}),
        ...(editedLine ? { operatorLotsEdited: true } : {}),
      };
    }
  });

  // Recover which fields the operator corrected directly before that distinction was stored.
  lines.forEach((line, index) => {
    if (line.directReviewFields !== undefined) return;
    const direct = new Set<string>();
    for (const c of state.corrections) {
      const m = /^(lineNo|lines)\.(\d+)\.(description|quantity|uom|unitPrice|lineTotal)$/.exec(c.path);
      if (!m) continue;
      const at =
        m[1] === 'lines' ? Number(m[2]) : lines.findIndex((l) => Number(l.sourceLineNumber) === Number(m[2]));
      if (at !== index) continue;
      const key = m[3] === 'uom' ? 'unit' : m[3]!;
      if ((line.editedReviewFields ?? []).includes(key)) direct.add(key);
    }
    if (direct.size) {
      const current = next.extraction!.lines[index]!;
      ensure().lines[index] = { ...current, directReviewFields: [...direct] };
    }
  });

  // Header dates corrected before the header recorded operator corrections.
  const header = state.extraction.header;
  if (header) {
    let h: DocIntelligenceExtractedHeader = header;
    for (const field of ['documentDate', 'dueDate'] as const) {
      const correctedKey = field === 'documentDate' ? 'documentDateCorrected' : 'dueDateCorrected';
      const ambiguousKey = field === 'documentDate' ? 'documentDateAmbiguous' : 'dueDateAmbiguous';
      if (h[correctedKey]) continue;
      const last = [...state.corrections].reverse().find((c) => c.path === `header.${field}`);
      if (!last || !same(last.newValue, h[field])) continue;
      let value = h[field] ?? null;
      if (value != null && !docIntIsCalendarDate(value)) {
        try {
          value = docIntParseOperatorDate(value, field === 'documentDate' ? 'Document date' : 'Due date').value;
        } catch {
          // Keep an unreadable historical value visible; the operator can correct it.
          h = { ...h, [correctedKey]: true, [ambiguousKey]: true };
          continue;
        }
      }
      h = { ...h, [field]: value, [correctedKey]: true, [ambiguousKey]: false };
    }
    if (h !== header) ensure().header = h;
  }

  return next;
}

/** Current header date. The printed text is shown only until the operator corrects the date. */
export function docIntHeaderDate(
  header: DocIntelligenceExtractedHeader | null | undefined,
  field: 'documentDate' | 'dueDate',
  corrections?: ReadonlyArray<Pick<DocIntelligenceCorrection, 'path'>> | null,
): { value: string | null; current: string | null; original: string | null; corrected: boolean; ambiguous: boolean } {
  const isDocument = field === 'documentDate';
  const current = nullable(header?.[field]);
  const original = nullable(isDocument ? header?.originalDocumentDateText : header?.originalDueDateText);
  const corrected = Boolean(
    (isDocument ? header?.documentDateCorrected : header?.dueDateCorrected) ||
      corrections?.some((c) => c.path === `header.${field}`),
  );
  const ambiguous = Boolean(isDocument ? header?.documentDateAmbiguous : header?.dueDateAmbiguous);
  return {
    value: corrected ? current : original || current,
    current,
    original,
    corrected,
    ambiguous,
  };
}
