/**
 * Field parsers for embedded PDF text (multi-layout supplier documents).
 * Pure — no I/O. Does not invent documents that are not in the text.
 */
import {
  classifyDocument,
  isDocumentTitleLine,
  type ClassifyDocumentResult,
} from '../../../../../shared/domain/documentIntelligenceClassifySsot.js';
import {
  applyProposedLotsToLines,
  materializeProposedLotDates,
} from '../../../../../shared/domain/documentIntelligenceLotExtract.js';
import {
  annotateProposedLot,
  detectedLotSignals,
  emptyProposedLot,
  interpretLotDate,
  normalizeProposedLots,
  tallyCodeLooksLikeExpiryDate,
} from '../../../../../shared/domain/documentIntelligenceLotSsot.js';
import type {
  DocIntelligenceClassification,
  DocIntelligenceExtractedLine,
  DocIntelligenceProposedLot,
} from '../../../../../shared/domain/documentIntelligenceSsot.js';
import { extractPhotoInvoiceLines } from './photoInvoiceParsers.js';
import {
  filterProductLines,
  isFinancialSummaryLabel,
  isTableColumnHeaderLabel,
  scoreProductLineSet,
} from '../../../../../shared/domain/documentIntelligenceSummarySsot.js';

/**
 * Tally compact ": CODE" under a product row:
 * - When CODE is a calendar DDMMYYYY near the current year → proposed expiry (auto-fill),
 *   only when the line has no lot yet or a single lot without expiry.
 * - Otherwise CODE is the document batch (pharmacy Tally invoices), filled onto the line's
 *   single lot or a new lot when none exists — never a second row.
 * Does not invent dates. Output is normalized (deduped, quantity-checked) and idempotent.
 */
export function attachTallyCodeExpiryLots(
  lines: DocIntelligenceExtractedLine[],
  asOfDate = new Date().toISOString().slice(0, 10),
): DocIntelligenceExtractedLine[] {
  // Runs on extract and on every open — must be idempotent and never add rows to existing lots.
  return lines.map((line) => {
    const code = (line.supplierProductCode || '').trim();
    // Collapse stored duplicates first so "one lot" decisions below see the true lot count.
    let lots: DocIntelligenceProposedLot[] = normalizeProposedLots(line.proposedLots, line);

    const asExp = tallyCodeLooksLikeExpiryDate(code, { preferDmy: true });
    const alreadyHasDayExp = lots.some(
      (p) => p.expiryPrecision === 'DAY' && p.expiryDate && !p.flags.includes('AMBIGUOUS_DATE'),
    );

    if (asExp?.iso && !alreadyHasDayExp) {
      const codeExpiry = (base: Partial<DocIntelligenceProposedLot>) =>
        annotateProposedLot(
          materializeProposedLotDates(
            emptyProposedLot({
              ...base,
              expiryDate: null,
              expiryPrecision: 'UNKNOWN',
              originalExpiryText: code,
              quantity: base.quantity ?? line.quantity ?? null,
              uom: base.uom ?? line.uom ?? null,
              reviewStatus: 'EXTRACTED',
              fieldConfidence: Math.max(base.fieldConfidence ?? 0, 0.7),
            }),
            true,
          ),
          asOfDate,
        );
      // A calendar-date code is the expiry, never a batch.
      const signalled = lots
        .filter((p) => detectedLotSignals(p).detected)
        .map((p) => ((p.batchNumber || '').trim() === code ? { ...p, batchNumber: null } : p))
        .filter((p) => detectedLotSignals(p).detected);
      if (!signalled.length) {
        lots = [codeExpiry({})];
      } else if (signalled.length === 1 && !detectedLotSignals(signalled[0]).hasExpiry) {
        lots = [codeExpiry(signalled[0])];
      } else {
        lots = signalled;
      }
    } else if (code && !asExp) {
      // Tally ": CODE" under the product row is the document batch.
      // Fill it onto the line's lot (never prepend a second row); a batch read from the
      // Batch/Mfg/Expiry block wins, and several batch-less lots are left for review.
      const signalled = lots.filter((p) => detectedLotSignals(p).detected);
      const hasBatch = signalled.some((p) => Boolean((p.batchNumber || '').trim()));
      if (!hasBatch) {
        if (!signalled.length) {
          lots = [
            annotateProposedLot(
              materializeProposedLotDates(
                emptyProposedLot({
                  batchNumber: code,
                  quantity: line.quantity ?? null,
                  uom: line.uom ?? null,
                  reviewStatus: 'EXTRACTED',
                  fieldConfidence: 0.65,
                }),
                true,
              ),
              asOfDate,
            ),
          ];
        } else if (signalled.length === 1) {
          lots = [annotateProposedLot({ ...signalled[0], batchNumber: code }, asOfDate)];
        }
      }
    }

    const normalized = normalizeProposedLots(lots, line);
    return {
      ...line,
      proposedLots: normalized.length ? normalized : undefined,
    };
  });
}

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

const COMPANY_HINT =
  /\b(limited|ltd\.?|llc|plc|inc\.?|company|enterprises|traders|distributors|pharmacy|pharma|supplies|wholesale|gmbh|sarl|sa\b)\b/i;

const KNOWN_LABELS = new Set(
  [
    'invoice no',
    'invoice no.',
    'invoice number',
    'inv no',
    'inv #',
    'tax invoice no',
    'delivery note',
    'delivery note no',
    'dn no',
    'packing list',
    'grn no',
    'goods receipt no',
    "supplier's ref.",
    "supplier's ref",
    'supplier ref',
    "buyer's order no.",
    "buyer's order no",
    'po no',
    'po number',
    'purchase order no',
    'quote no',
    'quotation no',
    'credit note no',
    'dated',
    'date',
    'invoice date',
    'due date',
    'mode/terms of payment',
    'terms',
    'payment terms',
    'other reference(s)',
    'other references',
    'e-mail',
    'email',
    'tel',
    'phone',
    'tin',
    'vat',
    'pin',
  ].map((s) => s.toLowerCase()),
);

export function parseMoney(raw: string): number | null {
  const n = Number(
    String(raw)
      .replace(/\b(UGX|USD|EUR|GBP|KES|TZS|RWF|SHS)\b/gi, '')
      .replace(/,/g, '')
      .trim(),
  );
  return Number.isFinite(n) && raw.replace(/[^0-9]/g, '').length > 0 ? n : null;
}

export function normalizeDocDate(raw: string): string | null {
  const t = raw.trim();
  const mon = t.match(/^(\d{1,2})[-/\s]([A-Za-z]{3,9})[-/\s](\d{2,4})$/);
  if (mon) {
    const dd = mon[1].padStart(2, '0');
    const mm = MONTHS[mon[2].slice(0, 3).toLowerCase()];
    if (!mm) return t;
    let yyyy = mon[3];
    if (yyyy.length === 2) yyyy = `20${yyyy}`;
    return `${yyyy}-${mm}-${dd}`;
  }
  const iso = t.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) return t;
  const dmy = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
  if (dmy) {
    const dd = dmy[1].padStart(2, '0');
    const mm = dmy[2].padStart(2, '0');
    let yyyy = dmy[3];
    if (yyyy.length === 2) yyyy = `20${yyyy}`;
    return `${yyyy}-${mm}-${dd}`;
  }
  return t || null;
}

function nonEmptyLines(text: string): string[] {
  return text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
}

function isFormLabel(line: string): boolean {
  const n = line.toLowerCase().replace(/:$/, '').trim();
  return KNOWN_LABELS.has(n);
}

function labeledValue(text: string, labels: string[]): string | null {
  const lines = nonEmptyLines(text);
  const want = labels.map((l) => l.toLowerCase());
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const lower = raw.toLowerCase();
    for (const label of want) {
      const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const prefixed = raw.match(new RegExp(`^${escaped}\\s*[:.]?\\s+(.{2,80})$`, 'i'));
      if (
        prefixed?.[1] &&
        !isFormLabel(prefixed[1]) &&
        !isDocumentTitleLine(prefixed[1])
      ) {
        return prefixed[1].trim();
      }
    }
    const key = lower.replace(/:$/, '').trim();
    if (!want.includes(key)) continue;
    const next = lines[i + 1];
    if (!next || isFormLabel(next) || isDocumentTitleLine(next)) continue;
    if (/^--\s*\d+\s+of\s+\d+\s*--$/i.test(next)) continue;
    return next;
  }
  return null;
}

function looksLikeRef(value: string): boolean {
  return /^[A-Z0-9][A-Z0-9./\-]{2,40}$/i.test(value.trim());
}

/** Invoice / quote numbers from OCR must include a digit — reject garbage like "raed". */
function looksLikeDocumentNumber(value: string): boolean {
  const v = value.trim();
  if (!looksLikeRef(v)) return false;
  if (!/\d/.test(v)) return false;
  // Prefer short-ish document numbers; reject long OCR runs.
  if (v.length > 24) return false;
  return true;
}

export function guessClassificationFromText(
  text: string,
  filename?: string | null,
): DocIntelligenceClassification {
  return classifyDocument({ text, filename }).classification;
}

function firstLabeledRef(text: string, labels: string[]): string | null {
  const v = labeledValue(text, labels);
  return v && looksLikeRef(v) ? v.trim() : null;
}

export function extractExternalNumber(text: string): string | null {
  const stacked = labeledValue(text, [
    'invoice no',
    'invoice no.',
    'invoice number',
    'inv no',
    'tax invoice no',
    'quote no',
    'quotation no',
    'credit note no',
    'po no',
    'po number',
    'purchase order no',
    'grn no',
    'document no',
    'doc no',
  ]);
  if (stacked && looksLikeDocumentNumber(stacked)) return stacked.trim();
  const patterns = [
    /\b(SBILL-\d{4}-\d+)\b/i,
    /invoice\s*(?:no|number|#)\s*[:.]?\s*([A-Z0-9]*\d[A-Z0-9\-\/]*)/i,
    /nvoice\s*(?:\(page[^)]*\))?\s*.{0,40}?\b(\d{3,6})\b/i, // OCR often drops leading "I"
    /(?:quote|quotation)\s*(?:no|number|#)\s*[:.]?\s*([A-Z0-9]*\d[A-Z0-9\-\/]*)/i,
    /(?:PO|P\.O\.)\s*(?:no|number|#)?\s*[:.]?\s*([A-Z0-9]*\d[A-Z0-9\-\/]*)/i,
    /(?:doc(?:ument)?|ref(?:erence)?)\s*(?:no|number|#)\s*[:.]?\s*([A-Z0-9]*\d[A-Z0-9\-\/]*)/i,
  ];
  for (const p of patterns) {
    const m = text.match(p);
    if (m?.[1] && looksLikeDocumentNumber(m[1])) return m[1].trim();
  }
  return null;
}

export function extractDeliveryReference(text: string): string | null {
  return firstLabeledRef(text, ['delivery note', 'delivery note no', 'dn no', 'despatch no']);
}

export function extractPoReference(text: string): string | null {
  return firstLabeledRef(text, [
    "buyer's order no",
    "buyer's order no.",
    'po no',
    'po number',
    'purchase order no',
    'order no',
  ]);
}

export function extractDocumentDate(text: string): string | null {
  return interpretHeaderDate(text, ['dated', 'invoice date', 'quote date', 'order date', 'date']).iso;
}

export function interpretHeaderDate(
  text: string,
  labels: string[],
): { iso: string | null; original: string | null; ambiguous: boolean } {
  const stacked = labeledValue(text, labels);
  const original = stacked?.replace(/^(?:ugx|usd|eur)\s+/i, '').trim() || null;
  if (original && /\d/.test(original)) {
    const parsed = interpretLotDate(original, { preferDmy: true });
    if (parsed) {
      return {
        iso: parsed.ambiguous ? null : parsed.iso ?? normalizeDocDate(original),
        original,
        ambiguous: parsed.ambiguous,
      };
    }
    return { iso: normalizeDocDate(original), original, ambiguous: false };
  }
  const joined = labels.map((l) => l.replace(/\s+/g, '\\s+')).join('|');
  const m = text.match(
    new RegExp(
      `(?:${joined})\\s*[:.]?\\s*(\\d{1,2}[-/\\s][A-Za-z]{3,9}[-/\\s]\\d{2,4}|\\d{1,2}[/.-]\\d{1,2}[/.-]\\d{2,4}|\\d{4}-\\d{2}-\\d{2})`,
      'i',
    ),
  );
  if (m?.[1]) {
    const parsed = interpretLotDate(m[1], { preferDmy: true });
    return {
      iso: parsed?.ambiguous ? null : parsed?.iso ?? normalizeDocDate(m[1]),
      original: m[1],
      ambiguous: Boolean(parsed?.ambiguous),
    };
  }
  return { iso: null, original: null, ambiguous: false };
}

export function extractSupplierReference(text: string): string | null {
  return firstLabeledRef(text, [
    'supplier ref',
    "supplier's ref",
    "supplier's ref.",
    'supplier reference',
  ]);
}

export function extractGoodsReceiptReference(text: string): string | null {
  const labeled = firstLabeledRef(text, ['goods receipt', 'grn no', 'goods receipt no', 'gr no']);
  if (labeled) return labeled;
  const m = text.match(/\b(GR-\d{4}-\d+)\b/i);
  return m?.[1] ? m[1].toUpperCase() : null;
}

export function extractPaymentStatus(text: string): string | null {
  const labeled = labeledValue(text, ['status', 'payment status']);
  if (labeled && /^(unpaid|paid|partially_paid|partial|overdue)$/i.test(labeled.replace(/\s+/g, '_'))) {
    return labeled.trim().toUpperCase().replace(/\s+/g, '_');
  }
  const m = text.match(/\b(PARTIALLY_PAID|UNPAID|PAID|OVERDUE)\b/i);
  return m?.[1] ? m[1].toUpperCase() : null;
}

export function extractSupplierName(text: string): string | null {
  const labeled = text.match(/(?:from|supplier|vendor|sold\s*by|billed\s*by)\s*[:]\s*([^\n\r]{3,80})/i);
  if (labeled?.[1] && !isFormLabel(labeled[1]) && !/invoice/i.test(labeled[1])) return labeled[1].trim();

  const lines = nonEmptyLines(text);
  for (let i = 0; i < Math.min(lines.length, 40); i++) {
    if (/^supplier$/i.test(lines[i])) {
      const next = lines[i + 1];
      if (next && COMPANY_HINT.test(next) && next.length <= 90) {
        return next.replace(/\s+/g, ' ').trim();
      }
    }
    const tinCo = lines[i].match(/^tin\s*:\s*[\d\s]+(.+)$/i);
    if (tinCo?.[1] && COMPANY_HINT.test(tinCo[1])) {
      return tinCo[1].replace(/\s+/g, ' ').trim();
    }
  }

  let afterTitle = false;
  const scan = lines.slice(0, 40);
  for (let i = 0; i < scan.length; i++) {
    const line = scan[i];
    if (isDocumentTitleLine(line) || /supplier\s+invoice/i.test(line)) {
      afterTitle = true;
      continue;
    }
    if (!afterTitle && i > 12) continue;
    if (/^e-?mail\b|^tel\b|^phone\b|^vat\b|^tin\b|^website\b/i.test(line)) continue;
    if (isFormLabel(line) || /^supplier$/i.test(line)) continue;
    if (COMPANY_HINT.test(line) && line.length >= 5 && line.length <= 90) {
      return line.replace(/\s+/g, ' ').trim();
    }
    if (
      afterTitle &&
      /^[A-Z][A-Za-z0-9&.'\-\s]{4,80}$/.test(line) &&
      !/^(office of|p\.?o\.?\s*box|plot|road|street)/i.test(line)
    ) {
      return line.replace(/\s+/g, ' ').trim();
    }
  }
  return null;
}

export function extractCustomerName(text: string, supplierName: string | null): string | null {
  const lines = nonEmptyLines(text);
  let seenSupplier = !supplierName;
  for (const line of lines) {
    if (supplierName && line.toLowerCase() === supplierName.toLowerCase()) {
      seenSupplier = true;
      continue;
    }
    if (!seenSupplier) continue;
    if (/^e-?mail\b|^tel\b/i.test(line) || isFormLabel(line)) continue;
    if (isDocumentTitleLine(line)) continue;
    if (COMPANY_HINT.test(line) || /office of|ministry|hospital|clinic|university/i.test(line)) {
      if (supplierName && line.toLowerCase() === supplierName.toLowerCase()) continue;
      return line.replace(/\s+/g, ' ').trim();
    }
  }
  return null;
}

export function extractCurrency(text: string): string | null {
  const iso = text.match(/\b(UGX|USD|EUR|GBP|KES|TZS|RWF)\b/i);
  if (iso) return iso[1].toUpperCase();
  if (/\bugx\b|thousandugx|ugx\s*only|shs\.?\b|uganda\s*shilling/i.test(text)) return 'UGX';
  return null;
}

export function extractDocumentDateFromLabels(text: string, labels: string[]): string | null {
  return interpretHeaderDate(text, labels).iso;
}

export function extractLabeledMoney(text: string, labels: string[]): number | null {
  const lines = nonEmptyLines(text);
  const want = labels.map((l) => l.toLowerCase());
  for (let i = 0; i < lines.length; i++) {
    const key = lines[i].toLowerCase().replace(/:$/, '').trim();
    if (want.includes(key)) {
      const n = parseMoney(lines[i + 1] || '');
      if (n != null) return n;
    }
    for (const label of want) {
      const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      // Spaced: "Subtotal UGX 129,000.00" or glued: "SubtotalUGX 129,000.00" / "SubtotalUGX129,000.00"
      const prefixed = lines[i].match(
        new RegExp(
          `^${escaped}\\s*(?:[:.]\\s*)?(?:[A-Z]{3}\\s*)?([\\d,]+(?:\\.\\d{1,2})?)\\s*$`,
          'i',
        ),
      );
      if (prefixed) {
        const n = parseMoney(prefixed[1]);
        if (n != null) return n;
      }
      const glued = lines[i].match(
        new RegExp(
          `^${escaped}(?:UGX|USD|EUR|GBP|KES|TZS|RWF|ZAR|Shs)?\\s*([\\d,]+(?:\\.\\d{1,2})?)\\s*$`,
          'i',
        ),
      );
      if (glued) {
        const n = parseMoney(glued[1]);
        if (n != null) return n;
      }
    }
  }
  return null;
}

export function extractGrandTotal(text: string): number | null {
  const lines = nonEmptyLines(text);
  for (let i = lines.length - 1; i >= 0; i--) {
    const same = lines[i].match(
      /^(?:grand\s+|invoice\s+)?total\s+(?:[A-Z]{3}\s+)?([\d,]+(?:\.\d{1,2})?)\s*$/i,
    );
    if (same) return parseMoney(same[1]);
    // Glued pdf-parse: TotalUGX 129,000.00
    const glued = lines[i].match(
      /^(?:grand\s+|invoice\s+)?total(?:UGX|USD|EUR|GBP|KES|TZS|RWF|ZAR|Shs)?\s*([\d,]+(?:\.\d{1,2})?)\s*$/i,
    );
    if (glued) return parseMoney(glued[1]);
    if (/^(?:grand\s+|invoice\s+)?total$/i.test(lines[i])) {
      const n = parseMoney(lines[i + 1] || '');
      if (n != null) return n;
    }
  }
  return null;
}

const TALLY_LINE =
  /^(\d{1,4})\s+(.+?)\s+([\d,]+\.\d{2})\s+([A-Za-z]{1,16})\s+([\d,]+\.\d{2})\s+(\d+(?:\.\d+)?)\s*([A-Za-z]{1,16})?\s*$/;

const CODE_LINE = /^:?\s*([A-Za-z0-9][A-Za-z0-9._\-]{2,})\s*(?:\d+(?:\.\d+)?\s+[A-Za-z]+)?$/;

function isCanonicalMoney(raw: string): boolean {
  return /^(0|[1-9]\d{0,2})(,\d{3})+\.\d{2}$/.test(raw) || /^[1-9]\d{0,5}\.\d{2}$/.test(raw);
}

function trailingMoneyCandidates(s: string): Array<{ desc: string; amount: number; raw: string }> {
  const out: Array<{ desc: string; amount: number; raw: string }> = [];
  for (let i = 0; i < s.length; i++) {
    const rest = s.slice(i);
    if (!isCanonicalMoney(rest)) continue;
    const amount = parseMoney(rest);
    if (amount == null) continue;
    out.push({ desc: s.slice(0, i).replace(/\s+/g, ' ').trim(), amount, raw: rest });
  }
  return out;
}

function splitUomRate(s: string): { uom: string; rate: number } | null {
  const m = s.match(/^([A-Za-z]{1,16})([\d,]+\.\d{2})$/);
  if (!m) return null;
  const rate = parseMoney(m[2]);
  if (rate == null) return null;
  return { uom: m[1], rate };
}

function splitQtyUom(s: string): { qty: number; uom: string } | null {
  const m = s.match(/^(\d+(?:\.\d+)?)\s+([A-Za-z]{1,16})$/);
  if (!m) return null;
  const qty = parseMoney(m[1]);
  if (qty == null) return null;
  return { qty, uom: m[2] };
}

function pickDescAmount(
  glued: string,
  expected: number | null,
): { desc: string; amount: number } | null {
  const cands = trailingMoneyCandidates(glued).filter((c) => c.desc.length >= 2);
  if (cands.length === 0) return null;
  if (expected != null) {
    cands.sort((a, b) => Math.abs(a.amount - expected) - Math.abs(b.amount - expected));
    return cands[0];
  }
  return cands[cands.length - 1];
}

function peekCode(lines: string[], from: number): string | null {
  for (let j = from; j < Math.min(from + 4, lines.length); j++) {
    const row = lines[j];
    if (row === ':') continue;
    const m = row.match(CODE_LINE);
    if (m && !splitQtyUom(row) && !/^(continued|total)/i.test(row)) return m[1];
    if (/^\d{1,4}$/.test(row) || /^(?:grand\s+|invoice\s+)?total/i.test(row)) return null;
  }
  return null;
}

function tryPushFragmentedRow(
  out: DocIntelligenceExtractedLine[],
  lines: string[],
  sl: number,
  gluedDesc: string,
  uomIdx: number,
  layout: 'fragmented' | 'fragmented-continued',
): number | null {
  const uomRate = splitUomRate(lines[uomIdx] || '');
  const qtyUom = splitQtyUom(lines[uomIdx + 1] || '');
  if (!uomRate || !qtyUom) return null;
  const expected = uomRate.rate * qtyUom.qty;
  const split = pickDescAmount(gluedDesc, expected);
  if (!split) return null;
  // Reject header/noise / financial-summary "descriptions".
  if (
    split.desc.length < 3 ||
    /^(?:sl|description|quantity|rate|amount)$/i.test(split.desc) ||
    isFinancialSummaryLabel(split.desc)
  ) {
    return null;
  }
  const code = peekCode(lines, uomIdx + 2);
  out.push({
    sourceLineNumber: sl,
    description: split.desc,
    supplierProductCode: code,
    quantity: qtyUom.qty,
    uom: qtyUom.uom || uomRate.uom,
    unitPrice: uomRate.rate,
    lineTotal: split.amount,
    raw: {
      layout,
      source: [String(sl), gluedDesc, lines[uomIdx], lines[uomIdx + 1]].filter(Boolean).join(' | '),
    },
  });
  return uomIdx + 1;
}

function extractFragmentedTallyLines(text: string): DocIntelligenceExtractedLine[] {
  const lines = nonEmptyLines(text);
  const out: DocIntelligenceExtractedLine[] = [];
  let inTable = false;
  let nextSyntheticSl = 1;

  for (let i = 0; i < lines.length; i++) {
    const row = lines[i];
    if (/description of goods|^sl$/i.test(row) || /goodsamountperratequantity/i.test(row)) {
      inTable = true;
      continue;
    }
    if (isFinancialSummaryLabel(row)) {
      if (out.length > 0) break;
      continue;
    }
    if (/^(?:grand\s+|invoice\s+)?total$/i.test(row) || /^(?:grand\s+|invoice\s+)?total\s+[\d,]/i.test(row)) {
      // Multi-page: stop this page table but keep scanning for later pages.
      inTable = false;
      continue;
    }
    if (!inTable) continue;
    if (/^continued/i.test(row) || /^--\s*\d+\s+of\s+\d+/i.test(row)) continue;
    if (isDocumentTitleLine(row) || /^invoice\s*\(page/i.test(row)) {
      inTable = false;
      continue;
    }

    // Numbered SL row: "1" / "22" then glued description.
    if (/^\d{1,4}$/.test(row)) {
      const sl = Number(row);
      nextSyntheticSl = Math.max(nextSyntheticSl, sl + 1);
      const advanced = tryPushFragmentedRow(out, lines, sl, lines[i + 1] || '', i + 2, 'fragmented');
      if (advanced != null) {
        i = advanced;
      }
      continue;
    }

    // Continued rows after page break often lose the SL number in embedded text.
    // Pattern: DescriptionAmount / UomRate / Qty Uom / : / CODE
    if (/[\d,]+\.\d{2}/.test(row) && /[A-Za-z]{3,}/.test(row) && !/^pkt[\d,]/i.test(row)) {
      const advanced = tryPushFragmentedRow(
        out,
        lines,
        nextSyntheticSl,
        row,
        i + 1,
        'fragmented-continued',
      );
      if (advanced != null) {
        nextSyntheticSl += 1;
        i = advanced;
      }
    }
  }

  return filterProductLines(out);
}

const NATIVE_ERP_LINE =
  /^(\d{1,4})\s+(.+?)\s+(\d+(?:\.\d+)?)\s+([A-Za-z]{1,12})\s+(?:[A-Z]{3}\s+)?([\d,]+(?:\.\d{2}))\s+(?:[A-Z]{3}\s+)?([\d,]+(?:\.\d{2}))\s*$/;

function isMoneyLine(row: string): boolean {
  return parseMoney(row) != null && /[\d,]+\.\d{2}/.test(row);
}

function extractNativeErpInvoiceLines(text: string): DocIntelligenceExtractedLine[] {
  const rows = nonEmptyLines(text);
  const compact: DocIntelligenceExtractedLine[] = [];
  let inTable = false;
  for (const row of rows) {
    if (/line\s*items|#\s*product\/service|product\/service\s+qty/i.test(row)) {
      inTable = true;
      continue;
    }
    if (inTable && /^(qty|unit\s*cost|unit\s*price|#)$/i.test(row)) continue;
    if (inTable && (isFinancialSummaryLabel(row) || /^(amount\s+in\s+words|payment\s+history|notes)\b/i.test(row))) {
      break;
    }
    if (inTable && compact.length > 0 && /^(?:grand\s+|invoice\s+)?total\b/i.test(row)) break;
    if (!inTable && !NATIVE_ERP_LINE.test(row)) continue;
    inTable = true;
    const m = row.match(NATIVE_ERP_LINE);
    if (!m) continue;
    const description = m[2].replace(/\s+/g, ' ').trim();
    if (isFinancialSummaryLabel(description)) continue;
    compact.push({
      sourceLineNumber: Number(m[1]),
      description,
      quantity: parseMoney(m[3]),
      uom: m[4],
      unitPrice: parseMoney(m[5]),
      lineTotal: parseMoney(m[6]),
      raw: { layout: 'native-erp', source: row },
    });
  }
  if (compact.length > 0) return filterProductLines(compact);

  const out: DocIntelligenceExtractedLine[] = [];
  let table = false;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (/line\s*items|^#\s*$|product\/service/i.test(row)) {
      table = true;
      continue;
    }
    if (!table) continue;
    if (/^(qty|unit\s*cost|unit\s*price|#)$/i.test(row) || isTableColumnHeaderLabel(row)) continue;
    if (isFinancialSummaryLabel(row) || /^(amount\s+in\s+words|payment\s+history|notes)\b/i.test(row)) break;
    if (out.length > 0 && /^(?:grand\s+|invoice\s+)?total\b/i.test(row)) break;
    if (!/^\d{1,4}$/.test(row)) continue;
    const sl = Number(row);
    let j = i + 1;
    while (
      j < rows.length &&
      (/^(#|product\/service|qty|unit\s*cost|total)$/i.test(rows[j]) || isTableColumnHeaderLabel(rows[j]))
    ) {
      j += 1;
    }
    const description = rows[j] || '';
    if (!description || /^\d{1,4}$/.test(description) || isMoneyLine(description)) continue;
    if (isFinancialSummaryLabel(description)) {
      // Summary section reached (e.g. SubtotalUGX) — stop product table.
      break;
    }
    j += 1;
    let qty: number | null = null;
    let uom: string | null = null;
    const qtyUom = (rows[j] || '').match(/^(\d+(?:\.\d+)?)\s+([A-Za-z]{1,12})$/);
    if (qtyUom) {
      qty = parseMoney(qtyUom[1]);
      uom = qtyUom[2];
      j += 1;
    }
    const moneys: number[] = [];
    while (j < rows.length && isMoneyLine(rows[j]) && moneys.length < 2) {
      const n = parseMoney(rows[j]);
      if (n != null) moneys.push(n);
      j += 1;
    }
    if (qty == null && moneys.length === 0) continue;
    out.push({
      sourceLineNumber: sl,
      description: description.replace(/\s+/g, ' ').trim(),
      quantity: qty,
      uom,
      unitPrice: moneys[0] ?? null,
      lineTotal: moneys[1] ?? moneys[0] ?? null,
      raw: { layout: 'native-erp-fragmented', source: rows.slice(i, j).join(' | ') },
    });
  }
  return filterProductLines(out);
}

function scoreExtractedLines(lines: DocIntelligenceExtractedLine[]): number {
  return scoreProductLineSet(lines);
}

export function extractTallyStyleLines(text: string): DocIntelligenceExtractedLine[] {
  const candidates = [
    extractNativeErpInvoiceLines(text),
    extractCompactTallyLines(text),
    extractFragmentedTallyLines(text),
    extractGenericGoodsLines(text),
    extractPhotoInvoiceLines(text),
  ];
  let best: DocIntelligenceExtractedLine[] = [];
  let bestScore = -1;
  for (const c of candidates) {
    const filtered = filterProductLines(c);
    const s = scoreExtractedLines(filtered);
    if (s > bestScore) {
      best = filtered;
      bestScore = s;
    }
  }
  return best;
}

/** Numbered / spaced rows: 1  Description  qty  uom  rate  amount */
function extractGenericGoodsLines(text: string): DocIntelligenceExtractedLine[] {
  const lines = nonEmptyLines(text);
  const out: DocIntelligenceExtractedLine[] = [];
  let inTable = false;
  const header =
    /description|item\s*name|particulars|product|qty|quantity|amount|rate|price/i;

  for (const row of lines) {
    if (header.test(row) && /qty|quantity|amount|rate|price|uom/i.test(row)) {
      inTable = true;
      continue;
    }
    if (inTable && (isFinancialSummaryLabel(row) || /^(?:grand\s+|invoice\s+)?total\b/i.test(row))) break;
    if (!inTable && !/^\d{1,4}[\s.).-]/.test(row)) continue;
    inTable = true;
    if (isDocumentTitleLine(row) || isFormLabel(row) || isFinancialSummaryLabel(row)) continue;

    const numbered = row.match(
      /^(\d{1,4})[.)]?\s+(.+?)\s+([\d,]+(?:\.\d+)?)\s+([A-Za-z]{1,12})?\s*([\d,]+(?:\.\d{2})?)?\s*([\d,]+(?:\.\d{2})?)?\s*$/,
    );
    if (numbered && numbered[2].length >= 3) {
      const description = numbered[2].replace(/\s+/g, ' ').trim();
      if (isFinancialSummaryLabel(description)) continue;
      const qty = parseMoney(numbered[3]);
      const maybeRate = numbered[5] ? parseMoney(numbered[5]) : null;
      const maybeAmt = numbered[6] ? parseMoney(numbered[6]) : null;
      out.push({
        sourceLineNumber: Number(numbered[1]),
        description,
        quantity: qty,
        uom: numbered[4] || null,
        unitPrice: maybeRate,
        lineTotal: maybeAmt,
        raw: { layout: 'generic', source: row },
      });
    }
  }
  return filterProductLines(out);
}

function extractCompactTallyLines(text: string): DocIntelligenceExtractedLine[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const out: DocIntelligenceExtractedLine[] = [];
  let inTable = false;

  for (let i = 0; i < lines.length; i++) {
    const row = lines[i];
    if (/description of goods|\bsl\b.*\bquantity\b/i.test(row)) {
      inTable = true;
      continue;
    }
    if (!inTable) continue;
    if (isFinancialSummaryLabel(row) || /^(?:grand\s+|invoice\s+)?total\b/i.test(row)) break;
    if (/^continued/i.test(row)) continue;
    if (/^--\s*\d+\s+of\s+\d+/i.test(row)) {
      inTable = false;
      continue;
    }
    if (isDocumentTitleLine(row)) {
      inTable = false;
      continue;
    }

    const m = row.match(TALLY_LINE);
    if (!m) continue;
    const description = m[2].replace(/\s+/g, ' ').trim();
    if (isFinancialSummaryLabel(description)) continue;

    const qty = parseMoney(m[6]);
    const unitPrice = parseMoney(m[5]);
    const lineTotal = parseMoney(m[3]);
    const uom = (m[7] || m[4] || '').trim() || null;
    const nxt = (lines[i + 1] || '').trim();
    const codeMatch = nxt.match(/^:\s*([A-Za-z0-9][A-Za-z0-9._\-]*)\b/);

    out.push({
      sourceLineNumber: Number(m[1]),
      description,
      supplierProductCode: codeMatch?.[1] ?? null,
      quantity: qty,
      uom,
      unitPrice,
      lineTotal,
      raw: { layout: 'compact', source: row, per: m[4] },
    });
  }

  return filterProductLines(out);
}

export interface ParsedPdfFields {
  documentTypeHint: DocIntelligenceClassification;
  classificationMeta: ClassifyDocumentResult;
  externalDocumentNumber: string | null;
  deliveryReference: string | null;
  purchaseOrderReference: string | null;
  documentDate: string | null;
  supplierName: string | null;
  customerName: string | null;
  currency: string | null;
  total: number | null;
  taxId: string | null;
  dueDate: string | null;
  paymentTerms: string | null;
  subtotal: number | null;
  taxTotal: number | null;
  amountPaid: number | null;
  outstandingBalance: number | null;
  paymentStatus: string | null;
  supplierReference: string | null;
  goodsReceiptReference: string | null;
  originalDocumentDateText: string | null;
  originalDueDateText: string | null;
  documentDateAmbiguous: boolean;
  dueDateAmbiguous: boolean;
  lines: DocIntelligenceExtractedLine[];
  parseWarnings: string[];
}

export function parseEmbeddedPdfFields(text: string, filename?: string | null): ParsedPdfFields {
  const supplierName = extractSupplierName(text);
  // Financial summary / chrome never enter product matching.
  let lines = filterProductLines(extractTallyStyleLines(text));
  const total = extractGrandTotal(text);
  const externalDocumentNumber = extractExternalNumber(text);
  const deliveryReference = extractDeliveryReference(text);
  const purchaseOrderReference = extractPoReference(text);
  const hasLineAmounts = lines.some((l) => l.unitPrice != null || l.lineTotal != null);
  const hasLineQuantities = lines.some((l) => l.quantity != null);
  const classificationMeta = classifyDocument({
    text,
    filename,
    hasLineAmounts,
    hasLineQuantities,
    hasGrandTotal: total != null,
    hasInvoiceNumber: Boolean(externalDocumentNumber),
    hasDeliveryReference: Boolean(deliveryReference),
    hasPurchaseOrderReference: Boolean(purchaseOrderReference),
  });
  const subtotal = extractLabeledMoney(text, ['subtotal', 'sub total', 'net amount']);
  const taxTotal = extractLabeledMoney(text, ['vat', 'tax', 'tax total', 'vat amount']);
  const amountPaid = extractLabeledMoney(text, ['amount paid', 'paid']);
  const outstandingBalance = extractLabeledMoney(text, [
    'balance due',
    'outstanding',
    'outstanding balance',
    'balance',
  ]);
  const invoiceDate = interpretHeaderDate(text, ['invoice date', 'dated', 'quote date', 'order date']);
  const due = interpretHeaderDate(text, ['due date', 'payment due']);
  const supplierReference = extractSupplierReference(text);
  const goodsReceiptReference = extractGoodsReceiptReference(text);
  const paymentStatus = extractPaymentStatus(text);
  const parseWarnings: string[] = [];
  const lineSum = lines.reduce((s, l) => s + (l.lineTotal ?? 0), 0);
  if (total != null && lines.length > 0 && lineSum > 0 && Math.abs(lineSum - total) > 1) {
    parseWarnings.push(
      `Line totals (${lineSum}) do not equal document total (${total}) — flagged, not auto-corrected`,
    );
  }
  if (invoiceDate.ambiguous) {
    parseWarnings.push(
      `Invoice date "${invoiceDate.original}" is ambiguous (day/month). Original text kept; confirm before posting.`,
    );
  }
  if (due.ambiguous) {
    parseWarnings.push(
      `Due date "${due.original}" is ambiguous (day/month). Original text kept; confirm before posting.`,
    );
  }
  if (amountPaid != null && total != null && amountPaid === total) {
    parseWarnings.push('Amount paid equals invoice total — recorded as observed, not posted as a payment.');
  }
  const loted = applyProposedLotsToLines(text, lines, {
    asOfDate: new Date().toISOString().slice(0, 10),
    preferDmy: true,
  });
  // Keep supplierProductCode for catalogue matching.
  // If the Tally ": CODE" is an 8-digit calendar date (DDMMYYYY), treat it as document
  // expiry so track-expiry products auto-fill — never as a typed batch/SKU echo.
  lines = attachTallyCodeExpiryLots(loted.lines);
  parseWarnings.push(...loted.warnings);
  return {
    documentTypeHint: classificationMeta.classification,
    classificationMeta,
    externalDocumentNumber,
    deliveryReference,
    purchaseOrderReference,
    documentDate: invoiceDate.iso,
    dueDate: due.iso,
    originalDocumentDateText: invoiceDate.original,
    originalDueDateText: due.original,
    documentDateAmbiguous: invoiceDate.ambiguous,
    dueDateAmbiguous: due.ambiguous,
    supplierName,
    customerName: extractCustomerName(text, supplierName),
    currency: extractCurrency(text),
    total,
    amountPaid,
    outstandingBalance,
    paymentStatus,
    supplierReference,
    goodsReceiptReference,
    taxId: labeledValue(text, ['tin', 'vat', 'pin', 'tax id']),
    paymentTerms: labeledValue(text, ['mode/terms of payment', 'payment terms', 'terms']),
    subtotal,
    taxTotal,
    lines,
    parseWarnings,
  };
}
