/**
 * Extract proposed batch / expiry / MFG from document or label text.
 * Does not create lots or receive stock.
 */
import type { DocIntelligenceExtractedLine, DocIntelligenceProposedLot } from './documentIntelligenceSsot.js';
import {
  annotateProposedLot,
  detectedLotSignals,
  emptyProposedLot,
  interpretLotDate,
  splitLinesByProposedLots,
} from './documentIntelligenceLotSsot.js';

const BATCH_LABEL =
  /\b(?:batch(?:\s*(?:no\.?|number|#))?|bach|lot(?:\s*(?:no\.?|number|code|#))?|b\/n|manufacturing\s*batch)\b/i;
const EXP_LABEL =
  /\b(?:expiry(?:\s*date)?|expiration(?:\s*date)?|expiy|expires|use\s*by|best\s*before|valid\s*until|exp\.?\s*(?:dt\.?|date)(?=\s*[:.~]|\s+\d)|exp(?=\s*[:.~]|\s+\d))/i;
/** Regex source: OCR misreads of "Mfg Dt." ("Mig Dt.", "Mtg Dt.") — only with the "Dt" suffix. */
export const OCR_MFG_DT_VARIANT = String.raw`m[it]g\s*dt\.?`;
const MFG_LABEL = new RegExp(
  String.raw`\b(?:manufactur(?:ed|ing|e)(?:\s*(?:on|date|dt\.?))?|manuf\.?(?:\s*(?:dt\.?|date))?|production\s*date|date\s*of\s*(?:manufacture|mfg)|mf[gd](?:\s*(?:dt\.?|date))?|d\.?o\.?m|${OCR_MFG_DT_VARIANT})\b`,
  'i',
);

const UNREADABLE_TOKEN = /^(?:\?+|#+|\*+|x{2,}|illegible|unreadable|blur(?:red)?)$/i;

function nonEmptyLines(text: string): string[] {
  return text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
}

function pageOfLineIndex(lines: string[], idx: number): number {
  let page = 1;
  for (let i = 0; i <= idx && i < lines.length; i++) {
    const m = lines[i].match(/^--\s*(\d+)\s+of\s+\d+\s*--$/i);
    if (m) page = Number(m[1]);
  }
  return page;
}

function valueAfterLabel(line: string, label: RegExp): string | null {
  const m = line.match(label);
  if (!m || m.index == null) return null;
  // OCR noise often inserts ~~ or — between label and value (e.g. "Expiry ~~: 30-Sep-2028").
  const after = line
    .slice(m.index + m[0].length)
    .replace(/^[\s:~.—\-#]+/, '')
    .replace(/^[\s:~.—\-#]+/, '');
  if (!after) return null;
  const cut = after.split(
    /\s+(?=batch|lot\b|b\/n|exp(?:iry|iration)?|use\s+by|best\s+before|mf[gd]|manuf|d\.?o\.?m\b|qty|quantity)/i,
  )[0];
  return cut
    .replace(/[,;]+$/, '')
    .replace(/^[~.—\-\s]+/, '')
    .replace(/[~.—\-\s]+$/, '')
    .trim() || null;
}

const LEADING_DATE =
  /^(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[/.\-\s][A-Za-z]{3,9}[/.\-\s]\d{2,4}|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|[A-Za-z]{3,9}[.\-\s/]+\d{2,4}|\d{1,2}[/.-]\d{4})\b/;

/** Regex source: optional one- or two-character OCR artefact between a date label and its date. */
export const OCR_DATE_LABEL_NOISE = String.raw`(?:\S{1,2}\s+)?`;

/** OCR often reads the label colon as "©" or a stray digit ("Expiry © 31-Mar-2028"); keep only the date. */
export function dropNoiseBeforeDate(value: string | null): string | null {
  if (!value || LEADING_DATE.test(value)) return value;
  const m = value.match(/^\S{1,2}\s+(.+)$/);
  return m && LEADING_DATE.test(m[1]) ? m[1] : value;
}

function parseBatchToken(raw: string | null): { value: string | null; unreadable: boolean } {
  if (!raw) return { value: null, unreadable: false };
  const t = raw.replace(/^[:.\-#\s]+/, '').trim();
  if (!t) return { value: null, unreadable: false };
  if (UNREADABLE_TOKEN.test(t) || /[?]{2,}/.test(t)) return { value: null, unreadable: true };
  if (/^(mfg|exp|qty|batch|lot|ea|pc)$/i.test(t)) return { value: null, unreadable: false };
  const m = t.match(/^([A-Z0-9][A-Z0-9._\-\/]{1,32})/i);
  return m ? { value: m[1], unreadable: false } : { value: null, unreadable: false };
}

function parseBatchDetailRow(line: string): Partial<DocIntelligenceProposedLot> | null {
  if (!BATCH_LABEL.test(line) && !/^[A-Z0-9][A-Z0-9._\-\/]{2,}\s+\d+/.test(line)) {
    if (!EXP_LABEL.test(line) && !MFG_LABEL.test(line)) return null;
  }
  const batchCap =
    valueAfterLabel(line, BATCH_LABEL) ||
    (BATCH_LABEL.test(line) ? null : line.match(/^([A-Z0-9][A-Z0-9._\-\/]*\d[A-Z0-9._\-\/]*)\b/)?.[1]);
  const batch = parseBatchToken(batchCap ?? null);
  const expCap = dropNoiseBeforeDate(valueAfterLabel(line, EXP_LABEL));
  const mfgCap = dropNoiseBeforeDate(valueAfterLabel(line, MFG_LABEL));
  const qtyM = line.match(/(?:qty|quantity)\s*[:.]?\s*(\d+(?:\.\d+)?)\s*([A-Za-z]{1,12})?/i) ||
    line.match(/\b(\d+(?:\.\d+)?)\s+(EA|PC|PKT|BOX|VIALS?|AMPS?|TAB|CAPS?)\b/i);
  const trailingDate = line.match(
    /(\d{4}-\d{2}-\d{2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|[A-Za-z]{3,9}[.\-\s/]+\d{4}|\d{1,2}[/.-]\d{4})\s*$/,
  );
  if (!batch.value && !batch.unreadable && !expCap && !mfgCap && !trailingDate) return null;
  const lot = emptyProposedLot({
    batchNumber: batch.value,
    originalExpiryText: expCap || (!MFG_LABEL.test(line) ? trailingDate?.[1] ?? null : null),
    originalMfgText: mfgCap || (MFG_LABEL.test(line) && !EXP_LABEL.test(line) ? trailingDate?.[1] ?? null : null),
    quantity: qtyM ? Number(qtyM[1]) : null,
    uom: qtyM?.[2] ?? null,
    reviewStatus: batch.unreadable ? 'UNREADABLE' : 'EXTRACTED',
    flags: batch.unreadable ? ['UNREADABLE'] : [],
  });
  return lot;
}

/** Flags about how the machine read a lot; an operator's save replaces that reading. */
const READING_FLAGS = new Set([
  'AMBIGUOUS_DATE',
  'MONTH_PRECISION',
  'INVALID_DATE',
  'ASSOCIATION_AMBIGUOUS',
  'CONFLICTING',
  'DATE_ORDER_INFERRED',
]);

/**
 * Lots saved from the review screen. Date flags are re-derived from the operator's text, and a
 * lot with nothing left to review is CONFIRMED (date checks such as EXPIRED still apply).
 */
export function operatorReviewedLots(
  lots: ReadonlyArray<Partial<DocIntelligenceProposedLot>>,
  asOfDate: string,
): DocIntelligenceProposedLot[] {
  return lots.map((l) => {
    const base: DocIntelligenceProposedLot = {
      ...emptyProposedLot(),
      ...l,
      flags: (l.flags ?? []).filter((f) => !READING_FLAGS.has(f)),
      reviewStatus: l.reviewStatus === 'UNREADABLE' ? 'UNREADABLE' : 'EXTRACTED',
    };
    const lot = annotateProposedLot(materializeProposedLotDates(base, true), asOfDate);
    return lot.reviewStatus === 'EXTRACTED' ? { ...lot, reviewStatus: 'CONFIRMED' } : lot;
  });
}

export function materializeProposedLotDates(
  lot: DocIntelligenceProposedLot,
  preferDmy: boolean,
): DocIntelligenceProposedLot {
  const entered = lot.operatorValues;
  const exp = interpretLotDate(
    entered?.expiry !== undefined ? entered.expiry : lot.originalExpiryText,
    { preferDmy },
  );
  const mfg = interpretLotDate(
    entered?.manufacturing !== undefined ? entered.manufacturing : lot.originalMfgText,
    { preferDmy },
  );
  // Idempotent flag set — re-materialize must not duplicate or invent flags.
  const flags = new Set<DocIntelligenceProposedLot['flags'][number]>(lot.flags);
  if (exp?.ambiguous) flags.add('AMBIGUOUS_DATE');
  if (exp?.invalid && lot.originalExpiryText) flags.add('INVALID_DATE');
  if (mfg?.invalid && lot.originalMfgText) flags.add('INVALID_DATE');
  const flagList = [...flags];
  return {
    ...lot,
    expiryDate: exp?.ambiguous || exp?.precision === 'MONTH' ? null : exp?.iso ?? null,
    expiryPrecision: exp?.precision ?? 'UNKNOWN',
    manufacturingDate: mfg?.ambiguous || mfg?.precision === 'MONTH' ? null : mfg?.iso ?? null,
    // Original document text is SSOT — never rewritten to ISO (no display drift).
    originalExpiryText: lot.originalExpiryText,
    originalMfgText: lot.originalMfgText,
    flags: flagList,
    reviewStatus: flagList.includes('UNREADABLE')
      ? 'UNREADABLE'
      : exp?.ambiguous || exp?.precision === 'MONTH'
        ? 'NEEDS_CONFIRMATION'
        : lot.reviewStatus,
  };
}

function matchTokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/(\d)([a-z])/g, '$1 $2')
    .replace(/([a-z])(\d)/g, '$1 $2')
    .split(/[^a-z0-9%]+/)
    .filter(Boolean);
}

/** Fewest skipped row tokens with `want` in order (≤ maxGap skips between neighbours); null when absent. */
function orderedTokenGap(have: string[], want: string[], maxGap: number): number | null {
  let best: number | null = null;
  for (let s = 0; s < have.length; s++) {
    if (have[s] !== want[0]) continue;
    let pos = s;
    let total = 0;
    let ok = true;
    for (let k = 1; k < want.length && ok; k++) {
      let j = pos + 1;
      while (j < have.length && j - pos - 1 < maxGap && have[j] !== want[k]) j += 1;
      if (j >= have.length || have[j] !== want[k]) ok = false;
      else {
        total += j - pos - 1;
        pos = j;
      }
    }
    if (ok && (best == null || total < best)) best = total;
  }
  return best;
}

const DESC_MATCH_TOKENS = 8;
const DESC_MATCH_MAX_GAP = 2;

/**
 * Row index of a product description in OCR/document text. Exact prefix first; otherwise
 * the description's tokens in order on one non-lot row (OCR spacing, stray punctuation and
 * dropped dosage-form words), closest row wins; an exact tie matches nothing.
 */
function findDescriptionRow(rows: string[], desc: string, claimed: ReadonlySet<number> = new Set()): number {
  const exact = desc.toLowerCase().slice(0, 24);
  const direct = rows.findIndex((r, i) => !claimed.has(i) && r.toLowerCase().includes(exact));
  if (direct >= 0) return direct;
  const tokens = matchTokens(desc);
  const anchor = tokens.findIndex((t) => t.length >= 3);
  const want = anchor >= 0 ? tokens.slice(anchor, anchor + DESC_MATCH_TOKENS) : [];
  if (want.length < 2) return -1;
  let best = -1;
  let bestGap = Infinity;
  let tied = false;
  rows.forEach((row, i) => {
    if (claimed.has(i)) return;
    if (BATCH_LABEL.test(row) || EXP_LABEL.test(row) || MFG_LABEL.test(row)) return;
    const gap = orderedTokenGap(matchTokens(row), want, DESC_MATCH_MAX_GAP);
    if (gap == null) return;
    if (gap < bestGap) {
      best = i;
      bestGap = gap;
      tied = false;
    } else if (gap === bestGap) {
      tied = true;
    }
  });
  // Two rows fit equally well — never guess which product owns the lot.
  return tied ? -1 : best;
}

function looksLikeProductHeader(line: string): boolean {
  if (BATCH_LABEL.test(line) || EXP_LABEL.test(line) || MFG_LABEL.test(line)) return false;
  if (/^--\s*\d+\s+of\s+\d+/i.test(line)) return false;
  if (/^(invoice|delivery|packing|total|subtotal|supplier|qty|description)/i.test(line)) return false;
  return /[A-Za-z]{3,}/.test(line) && line.length >= 4 && line.length <= 120;
}

export function extractLabelBlocks(
  text: string,
  opts?: { asOfDate?: string; preferDmy?: boolean; meanOcrConfidence?: number | null },
): DocIntelligenceExtractedLine[] {
  const asOf = opts?.asOfDate ?? new Date().toISOString().slice(0, 10);
  const preferDmy = opts?.preferDmy !== false;
  const lowOcr = opts?.meanOcrConfidence != null && opts.meanOcrConfidence < 40;
  const chunks = text
    .split(/\n{2,}/)
    .map((c) => c.trim())
    .filter(Boolean);
  const blocks = chunks.length > 1 ? chunks : splitSequentialLabels(nonEmptyLines(text));
  const lines: DocIntelligenceExtractedLine[] = [];
  let n = 1;
  for (const block of blocks) {
    const rows = nonEmptyLines(block);
    if (!rows.length) continue;
    const desc = rows.find((r) => looksLikeProductHeader(r)) || rows[0];
    let lot = emptyProposedLot();
    for (const row of rows) {
      const part = parseBatchDetailRow(row);
      if (!part) continue;
      lot = {
        ...lot,
        ...part,
        flags: [...lot.flags, ...(part.flags ?? [])],
        batchNumber: part.batchNumber ?? lot.batchNumber,
        originalExpiryText: part.originalExpiryText ?? lot.originalExpiryText,
        originalMfgText: part.originalMfgText ?? lot.originalMfgText,
        quantity: part.quantity ?? lot.quantity,
        uom: part.uom ?? lot.uom,
      };
    }
    if (lowOcr) {
      // Keep observed batch/expiry tokens; flag for confirmation — do not wipe partial success.
      lot = {
        ...lot,
        reviewStatus: 'NEEDS_CONFIRMATION',
        fieldConfidence: Math.min(lot.fieldConfidence ?? 0.45, 0.4),
      };
    }
    lot = annotateProposedLot(materializeProposedLotDates(lot, preferDmy), asOf);
    if (blocks.length > 1) lot = { ...lot, labelAssociationNeedsConfirm: true, flags: [...lot.flags, 'ASSOCIATION_AMBIGUOUS'] };
    lines.push({
      sourceLineNumber: n,
      description: desc,
      quantity: lot.quantity,
      uom: lot.uom,
      proposedLots: [lot],
      raw: { layout: 'product-label', source: block.slice(0, 400) },
    });
    n += 1;
  }
  return lines;
}

function splitSequentialLabels(rows: string[]): string[] {
  const blocks: string[] = [];
  let cur: string[] = [];
  for (const row of rows) {
    if (looksLikeProductHeader(row) && cur.length > 0 && cur.some((l) => BATCH_LABEL.test(l) || EXP_LABEL.test(l))) {
      blocks.push(cur.join('\n'));
      cur = [row];
    } else {
      cur.push(row);
    }
  }
  if (cur.length) blocks.push(cur.join('\n'));
  return blocks;
}

function coalesceSparseLots(lots: DocIntelligenceProposedLot[]): DocIntelligenceProposedLot[] {
  if (lots.length <= 1) return lots;
  const batches = lots.filter((l) => l.batchNumber);
  const sharedExp = lots.find((l) => l.expiryDate || l.originalExpiryText);
  const sharedMfg = lots.find((l) => l.manufacturingDate || l.originalMfgText);
  const merge = (base: DocIntelligenceProposedLot): DocIntelligenceProposedLot => ({
    ...base,
    expiryDate: base.expiryDate ?? sharedExp?.expiryDate ?? null,
    originalExpiryText: base.originalExpiryText ?? sharedExp?.originalExpiryText ?? null,
    expiryPrecision:
      base.expiryPrecision !== 'UNKNOWN' ? base.expiryPrecision : sharedExp?.expiryPrecision ?? 'UNKNOWN',
    manufacturingDate: base.manufacturingDate ?? sharedMfg?.manufacturingDate ?? null,
    originalMfgText: base.originalMfgText ?? sharedMfg?.originalMfgText ?? null,
    flags: [...new Set([...base.flags, ...(sharedExp?.flags ?? []), ...(sharedMfg?.flags ?? [])])],
    reviewStatus: base.reviewStatus,
  });
  if (batches.length === 0) {
    return sharedExp || sharedMfg ? [merge(emptyProposedLot())] : [];
  }
  const out: DocIntelligenceProposedLot[] = [];
  for (const b of batches) {
    const prev = out.find((x) => x.batchNumber === b.batchNumber);
    if (!prev) {
      out.push(merge(b));
      continue;
    }
    const a = prev.expiryDate || prev.originalExpiryText || '';
    const c = b.expiryDate || b.originalExpiryText || '';
    if (c && a && c !== a) out.push(b);
  }
  return out;
}

function detectConflicts(lines: DocIntelligenceExtractedLine[]): DocIntelligenceExtractedLine[] {
  const byKey = new Map<string, DocIntelligenceProposedLot[]>();
  for (const line of lines) {
    for (const lot of line.proposedLots ?? []) {
      if (!lot.batchNumber) continue;
      const key = `${(line.description || '').toLowerCase()}|${lot.batchNumber.toLowerCase()}`;
      const list = byKey.get(key) ?? [];
      list.push(lot);
      byKey.set(key, list);
    }
  }
  const conflictKeys = new Set<string>();
  for (const [key, lots] of byKey) {
    const exps = new Set(lots.map((l) => l.expiryDate || l.originalExpiryText || ''));
    if (exps.size > 1) conflictKeys.add(key);
  }
  return lines.map((line) => ({
    ...line,
    proposedLots: (line.proposedLots ?? []).map((lot) => {
      const key = `${(line.description || '').toLowerCase()}|${(lot.batchNumber || '').toLowerCase()}`;
      if (!conflictKeys.has(key)) return lot;
      return {
        ...lot,
        flags: [...new Set([...lot.flags, 'CONFLICTING' as const])],
        reviewStatus: 'NEEDS_CONFIRMATION' as const,
      };
    }),
  }));
}

export function applyProposedLotsToLines(
  text: string,
  lines: DocIntelligenceExtractedLine[],
  opts?: { asOfDate?: string; preferDmy?: boolean; meanOcrConfidence?: number | null },
): { lines: DocIntelligenceExtractedLine[]; warnings: string[] } {
  const asOf = opts?.asOfDate ?? new Date().toISOString().slice(0, 10);
  const preferDmy = opts?.preferDmy !== false;
  const warnings: string[] = [];
  const rows = nonEmptyLines(text);

  // Each document row starts at most one line; the most specific description claims first,
  // so "Panadol" cannot take "Panadol Extra"'s row and repeated descriptions take successive rows.
  const startOf = new Map<number, number>();
  const claimed = new Set<number>();
  [...lines.keys()]
    .filter((k) => (lines[k].description || '').trim())
    .sort((a, b) => (lines[b].description || '').trim().length - (lines[a].description || '').trim().length || a - b)
    .forEach((k) => {
      const row = findDescriptionRow(rows, (lines[k].description || '').trim(), claimed);
      startOf.set(k, row);
      if (row >= 0) claimed.add(row);
    });
  const startRows = [...claimed].sort((a, b) => a - b);

  const enriched = lines.map((line, lineIdx) => {
    const desc = (line.description || '').trim();
    if (!desc) return line;
    // Batch / Expiry table columns are the line's lot; nearby text ("BATCH-…" read as a label) is not.
    if (line.raw?.lotColumns === true) {
      const cell = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
      const lot = annotateProposedLot(
        materializeProposedLotDates(
          {
            ...emptyProposedLot(),
            batchNumber: cell(line.raw.rowBatch),
            originalExpiryText: cell(line.raw.rowExpiry),
            uom: line.uom ?? null,
            reviewStatus: 'EXTRACTED',
            fieldConfidence: 0.8,
          },
          preferDmy,
        ),
        asOf,
      );
      return { ...line, proposedLots: detectedLotSignals(lot).detected ? [lot] : [] };
    }
    const lots: DocIntelligenceProposedLot[] = [];
    const start = startOf.get(lineIdx) ?? -1;
    // Another line's product row ends this line's lot block.
    const end = startRows.find((r) => r > start) ?? rows.length;

    const consider = (row: string, page: number | null) => {
      const part = parseBatchDetailRow(row);
      if (!part) return;
      lots.push(
        annotateProposedLot(
          materializeProposedLotDates(
            {
              ...emptyProposedLot(),
              ...part,
              sourcePage: page,
              // Only a quantity printed on the batch row; the normalizer gives a sole lot the line qty.
              quantity: part.quantity ?? null,
              uom: part.uom ?? line.uom ?? null,
            },
            preferDmy,
          ),
          asOf,
        ),
      );
    };

    if (start >= 0) {
      consider(rows[start], pageOfLineIndex(rows, start));
      for (let i = start + 1; i < end; i++) {
        const row = rows[i];
        if (/^--\s*\d+\s+of\s+\d+/i.test(row)) continue;
        if (looksLikeProductHeader(row) && !BATCH_LABEL.test(row) && !EXP_LABEL.test(row) && i > start + 1) {
          const sameProduct = row.toLowerCase().includes(desc.toLowerCase().slice(0, 18));
          if (!sameProduct) break;
        }
        consider(row, pageOfLineIndex(rows, i));
      }
    }

    let unique = coalesceSparseLots(lots);
    // A Batch column on the product row fills the line's one lot; it never adds a second lot
    // and never overrides a batch read from the lot block.
    const rowBatch = typeof line.raw?.rowBatch === 'string' ? line.raw.rowBatch.trim() : '';
    if (rowBatch) {
      const signalled = unique.filter((l) => detectedLotSignals(l).detected);
      if (!signalled.length) {
        unique = [
          annotateProposedLot(
            materializeProposedLotDates(
              { ...emptyProposedLot(), batchNumber: rowBatch, uom: line.uom ?? null, reviewStatus: 'EXTRACTED', fieldConfidence: 0.65 },
              preferDmy,
            ),
            asOf,
          ),
        ];
      } else if (signalled.length === 1 && !(signalled[0].batchNumber || '').trim()) {
        unique = [annotateProposedLot({ ...signalled[0], batchNumber: rowBatch }, asOf)];
      }
    }

    // Page-level OCR confidence must not wipe field-level successes.
    // Keep readable batch/expiry text; flag for confirmation only.
    if (opts?.meanOcrConfidence != null && opts.meanOcrConfidence < 40) {
      if (!warnings.some((w) => /Photograph\/OCR confidence is low/i.test(w))) {
        warnings.push(
          'Photograph/OCR confidence is low — confirm batch and expiry; nothing was invented.',
        );
      }
      return {
        ...line,
        proposedLots: unique
          .map((l) =>
            annotateProposedLot(
              {
                ...l,
                reviewStatus: 'NEEDS_CONFIRMATION',
                fieldConfidence: Math.min(l.fieldConfidence ?? 0.45, 0.4),
                // Retain batch + expiry evidence — do not invent, do not discard.
                batchNumber: l.batchNumber,
                expiryDate: l.expiryDate,
                originalExpiryText: l.originalExpiryText,
                originalMfgText: l.originalMfgText,
                manufacturingDate: l.manufacturingDate,
              },
              asOf,
            ),
          )
          .filter((l) => detectedLotSignals(l).detected),
      };
    }

    return {
      ...line,
      proposedLots: unique.filter((l) => detectedLotSignals(l).detected),
    };
  });

  const split = splitLinesByProposedLots(enriched);
  const withConflicts = detectConflicts(split);
  if (withConflicts.some((l) => (l.proposedLots ?? []).some((p) => p.flags.includes('CONFLICTING')))) {
    warnings.push('Conflicting batch/expiry across pages — confirm; neither value was auto-chosen.');
  }
  return { lines: withConflicts, warnings };
}

const LABEL_FILENAME = /label|sticker|carton|pack(age)?/;

/**
 * A reconstructed table with several rows whose quantity × rate equals the amount is a commercial
 * document, even when OCR missed the word "invoice". Product labels print batch and expiry too.
 */
export function isProductLabelInsteadOfTable(
  text: string,
  filename: string | null | undefined,
  lines: ReadonlyArray<Pick<DocIntelligenceExtractedLine, 'quantity' | 'unitPrice' | 'lineTotal' | 'raw'>>,
): boolean {
  if (!looksLikeProductLabelDocument(text, filename)) return false;
  if (LABEL_FILENAME.test((filename || '').toLowerCase())) return true;
  const priced = lines.filter(
    (l) =>
      (l.raw as { photoTable?: { status?: string } } | undefined)?.photoTable?.status === 'confirmed' &&
      l.quantity != null &&
      l.unitPrice != null &&
      l.lineTotal != null,
  ).length;
  return priced < 2;
}

export function looksLikeProductLabelDocument(text: string, filename?: string | null): boolean {
  const f = (filename || '').toLowerCase();
  if (LABEL_FILENAME.test(f)) return true;
  const t = text.toLowerCase();
  const batchHits = (t.match(BATCH_LABEL) || []).length;
  const expHits = (t.match(EXP_LABEL) || []).length;
  return batchHits >= 1 && expHits >= 1 && !/\binvoice\b|\bdelivery note\b/.test(t);
}
