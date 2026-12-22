/**
 * Tolerant line/lot parsers for photographed / scanned Tally-style invoices.
 * Works on noisy OCR without inventing products, prices, or dates.
 */
import type { DocIntelligenceExtractedLine } from '../../../../../shared/domain/documentIntelligenceSsot.js';
import {
  applyProposedLotsToLines,
  materializeProposedLotDates,
  OCR_DATE_LABEL_NOISE,
  OCR_MFG_DT_VARIANT,
} from '../../../../../shared/domain/documentIntelligenceLotExtract.js';
import {
  annotateProposedLot,
  emptyProposedLot,
  interpretLotDate,
  normalizeLineProposedLots,
} from '../../../../../shared/domain/documentIntelligenceLotSsot.js';
import {
  filterProductLines,
  isFinancialSummaryLabel,
} from '../../../../../shared/domain/documentIntelligenceSummarySsot.js';

function nonEmptyLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.replace(/[|{}[~^]+/g, ' ').replace(/\s+/g, ' ').trim())
    .filter((l) => l.length > 1);
}

function parseMoney(raw: string): number | null {
  const cleaned = raw.replace(/[^\d.,]/g, '');
  if (!cleaned) return null;
  const n = Number(cleaned.replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

const MONEY = /([\d,]+\.\d{2})/g;
const UOM_TOKEN =
  'PA|PC|PCE|PCS|BC|BX|BQ|PKT|PKTS?|TAB|TABS?|CAPS?|AMPS?|AM|VI|VIALS?|BOTTLES?|TD';
/** Qty+UoM — never match money like "40,000.00 PA" or "500.00 PA" as quantity. */
const QTY_UOM_GLOBAL = new RegExp(
  `\\b(\\d{1,4}(?:\\.\\d)?)\\s*(${UOM_TOKEN})\\b`,
  'gi',
);
// OCR often reads Batch as Bach / Batoh; Expiry as Expiy / Expiny — still document labels.
const BATCH_RE =
  /\b(?:batch|bach|batoh|lot)\s*(?:no\.?|number|#)?\s*[:.\-]*\s*([A-Za-z0-9][A-Za-z0-9._\-\/]{1,24})/i;
const EXP_RE = new RegExp(
  String.raw`\b(?:expir(?:y|ation)?(?:\s*date)?|expiy|expiny|exp(?:\s*date)?|use\s*by)\s*[:.\-]*\s*` +
    OCR_DATE_LABEL_NOISE +
    String.raw`(\d{1,2}[-/\s]?[A-Za-z]{3,9}[-/\s]?\d{2,4}|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4})`,
  'i',
);
const MFG_RE = new RegExp(
  String.raw`\b(?:mfg(?:\s*dt\.?)?|mfd|${OCR_MFG_DT_VARIANT}|manufactur(?:ed|ing)(?:\s*date)?)\s*[:.\-]*\s*` +
    OCR_DATE_LABEL_NOISE +
    String.raw`(\d{1,2}[-/\s]?[A-Za-z]{3,9}[-/\s]?\d{2,4}|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4})`,
  'i',
);
const SL_START = /^(\d{1,3})[.)\s]+(.+)$/;

function moneyRanges(row: string): Array<[number, number]> {
  return [...row.matchAll(MONEY)].map((m) => [m.index ?? 0, (m.index ?? 0) + m[0].length]);
}

function overlapsMoney(start: number, end: number, ranges: Array<[number, number]>): boolean {
  return ranges.some(([a, b]) => start < b && end > a);
}

/**
 * Find qty + UoM that is NOT a money token glued to the "per" column.
 * Prefer the leftmost plausible qty (usually before rate/amount).
 */
export function findQtyUom(
  row: string,
): { quantity: number; uom: string; index: number; length: number } | null {
  const ranges = moneyRanges(row);
  QTY_UOM_GLOBAL.lastIndex = 0;
  let best: { quantity: number; uom: string; index: number; length: number } | null = null;
  let m: RegExpExecArray | null;
  while ((m = QTY_UOM_GLOBAL.exec(row))) {
    const start = m.index;
    const end = start + m[0].length;
    if (overlapsMoney(start, end, ranges)) continue;
    // Reject decimal money fragments ("500.00") — qty is almost never .00
    if (/\.\d{2}$/.test(m[1]) || m[1].includes('.')) continue;
    const quantity = Number(m[1]);
    if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 5000) continue;
    // Strength text ("400mg", "1000 MG") is not quantity — peek after UoM-less digits
    // is handled by requiring UoM; still reject absurd pack qtys for PA/BC.
    const uom = m[2].toUpperCase();
    if (quantity > 100 && !/^(PCE|PCS|PKT|PKTS)$/.test(uom)) continue;
    // Prefer earlier (description-side) match.
    if (!best || start < best.index) {
      best = { quantity, uom, index: start, length: m[0].length };
    }
  }
  return best;
}

/**
 * OCR often turns "2,600.00" into "2.6". If qty × repaired rate equals amount, accept repair.
 * Never invent rates that do not reconcile to the observed amount.
 */
function repairOcrThousandsRate(
  rate: number,
  amount: number,
  qty: number | null,
): { rate: number; qty: number | null } {
  if (rate >= 100) return { rate, qty };
  if (!(rate > 0 && rate < 100 && amount >= 100)) return { rate, qty };
  for (const mult of [1000, 100]) {
    const candidate = Math.round(rate * mult * 100) / 100;
    if (candidate < 100) continue;
    if (qty != null && qty > 0) {
      if (Math.abs(candidate * qty - amount) <= Math.max(1, amount * 0.02)) {
        return { rate: candidate, qty };
      }
    } else {
      const inferred = amount / candidate;
      if (
        Number.isFinite(inferred) &&
        inferred >= 1 &&
        inferred <= 500 &&
        Math.abs(inferred - Math.round(inferred)) < 0.02 &&
        Math.abs(candidate * Math.round(inferred) - amount) <= Math.max(1, amount * 0.02)
      ) {
        return { rate: candidate, qty: Math.round(inferred) };
      }
    }
  }
  return { rate, qty };
}

/**
 * Pick unit price + line total from money tokens; reconcile with qty when possible.
 */
export function pickRateAndAmount(
  moneys: number[],
  quantity: number | null,
): { unitPrice: number | null; lineTotal: number | null; quantity: number | null } {
  const vals = moneys.filter((n) => n > 0);
  if (!vals.length) return { unitPrice: null, lineTotal: null, quantity };

  let unitPrice: number | null = null;
  let lineTotal: number | null = null;
  let qty = quantity;

  if (vals.length >= 2) {
    // Typical: … rate amount (last two). Prefer larger value as amount when ambiguous.
    let a = vals[vals.length - 2];
    let b = vals[vals.length - 1];
    if (a > b * 2 && qty == null) {
      // Swapped OCR order — keep amount as the larger commercial total.
      const tmp = a;
      a = b;
      b = tmp;
    }
    if (qty != null && qty > 0) {
      const repaired = repairOcrThousandsRate(a, b, qty);
      a = repaired.rate;
      qty = repaired.qty;
      const errA = Math.abs(a * (qty ?? 1) - b);
      const errB = Math.abs(b * (qty ?? 1) - a);
      if (errA <= Math.max(1, b * 0.02) || errA <= errB) {
        unitPrice = a;
        lineTotal = b;
      } else if (errB <= Math.max(1, a * 0.02)) {
        unitPrice = b;
        lineTotal = a;
      } else {
        unitPrice = a;
        lineTotal = b;
      }
    } else {
      const repaired = repairOcrThousandsRate(a, b, null);
      a = repaired.rate;
      qty = repaired.qty;
      unitPrice = a;
      lineTotal = b;
      // Infer integer qty only from a plausible rate (not OCR scrap like 1.5).
      if (qty == null && a >= 100) {
        const inferred = b / a;
        if (
          Number.isFinite(inferred) &&
          inferred >= 1 &&
          inferred <= 500 &&
          Math.abs(inferred - Math.round(inferred)) < 0.02 &&
          Math.abs(a * Math.round(inferred) - b) <= Math.max(1, b * 0.02)
        ) {
          qty = Math.round(inferred);
        }
      }
    }
  } else {
    lineTotal = vals[0];
    unitPrice = qty === 1 ? vals[0] : vals[0];
  }

  return { unitPrice, lineTotal, quantity: qty };
}

function stripCommercialTokens(raw: string): string {
  return raw
    .replace(MONEY, ' ')
    .replace(QTY_UOM_GLOBAL, ' ')
    .replace(/\b(?:pkt|pa|pc|pce|pcs|bc|bx|bq|tab|caps?|amps?|am|vi|td)\b/gi, ' ')
    .replace(BATCH_RE, ' ')
    .replace(EXP_RE, ' ')
    .replace(MFG_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeDesc(raw: string): string {
  return stripCommercialTokens(raw);
}

function looksLikeProductDesc(s: string): boolean {
  if (s.length < 4 || s.length > 160) return false;
  if (isFinancialSummaryLabel(s)) return false;
  if (/^(batch|lot|expiry|exp|mfg|mfd|total|invoice|continued|amount|quantity|rate|disc)/i.test(s)) {
    return false;
  }
  if (
    /\b(?:wilson|kampala|uganda|tel[:\s]|po\s*box|nabunya|pharma\s+compan|salud\s+pharm|tin[:\s]|email)\b/i.test(
      s,
    )
  ) {
    return false;
  }
  const letters = (s.match(/[A-Za-z]/g) || []).length;
  const junk = (s.match(/[|{}[~^_=]|\.{2,}/g) || []).length;
  if (letters < 3) return false;
  if (junk > letters * 0.35) return false;
  return /[A-Za-z]{3,}/.test(s);
}

/** Prefer the most letter-dense product-like phrase (actual name, not OCR scrap). */
function scoreDescription(s: string): number {
  const letters = (s.match(/[A-Za-z]/g) || []).length;
  const words = s.split(/\s+/).filter((w) => /[A-Za-z]{3,}/.test(w)).length;
  const junk = (s.match(/[^A-Za-z0-9\s\-\/().]/g) || []).length;
  return letters + words * 4 - junk * 2;
}

function descriptionBeforeMoney(row: string): string {
  MONEY.lastIndex = 0;
  const first = MONEY.exec(row);
  const left = first && first.index != null ? row.slice(0, first.index) : row;
  return normalizeDesc(left.replace(SL_START, '$2'));
}

/**
 * Extract commercial lines from OCR of photographed Tally invoices:
 *   N Description ... Qty UoM Rate Amount
 *   Batch: XXX
 *   Expiry: DD-Mon-YY
 */
export function extractPhotoInvoiceLines(text: string): DocIntelligenceExtractedLine[] {
  const rows = nonEmptyLines(text);
  const out: DocIntelligenceExtractedLine[] = [];
  let nextSl = 1;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (isFinancialSummaryLabel(row)) {
      if (out.length > 0) break;
      continue;
    }
    if (/^(?:grand\s+)?total\b/i.test(row) && /[\d,]+\.\d{2}/.test(row) && out.length > 0) break;
    if (/^continued/i.test(row) || /^--\s*\d+\s+of\s+\d+/i.test(row)) continue;

    const moneys = [...row.matchAll(MONEY)]
      .map((m) => parseMoney(m[1]))
      .filter((n): n is number => n != null);
    const slMatch = row.match(SL_START);
    const hasSl = Boolean(slMatch);
    const body = slMatch ? slMatch[2] : row;

    // Product rows usually carry at least one money token (rate and/or amount).
    if (moneys.length < 1) continue;
    if (moneys.every((n) => n === 0)) continue;

    // Build description: text left of money; optionally prepend prior name-only row.
    let description = descriptionBeforeMoney(row);
    if (isFinancialSummaryLabel(description) || isFinancialSummaryLabel(row)) continue;
    if (i > 0) {
      const prev = rows[i - 1];
      const prevHasMoney = [...prev.matchAll(MONEY)].length > 0;
      // Never glue date/header/summary chrome onto a product description.
      if (
        !prevHasMoney &&
        !BATCH_RE.test(prev) &&
        !EXP_RE.test(prev) &&
        !isFinancialSummaryLabel(prev) &&
        !/^(?:invoice|due|date|supplier|status|paid|balance|total|tin|tel|ref)\b/i.test(prev) &&
        !/^--\s*\d+\s+of/i.test(prev) &&
        looksLikeProductDesc(normalizeDesc(prev))
      ) {
        const merged = normalizeDesc(`${normalizeDesc(prev)} ${description}`);
        if (scoreDescription(merged) >= scoreDescription(description)) {
          description = merged;
        }
      }
    }

    if (!description || description.length < 3) continue;
    description = description.replace(/^\d+(?:\.\d+)?\s+/, '').trim();
    if (!looksLikeProductDesc(description) && !(hasSl && moneys.length >= 1)) continue;
    if (!looksLikeProductDesc(description)) continue;

    // Reject Batch/Expiry fragments that OCR glued onto money lines.
    if (/^(?:batch|lot|expir|exp|mfg)\b/i.test(description) && scoreDescription(description) < 18) {
      continue;
    }

    const qtyHit = findQtyUom(row) || findQtyUom(body);
    let quantity: number | null = qtyHit?.quantity ?? null;
    let uom: string | null = qtyHit?.uom ?? null;

    const commercial = pickRateAndAmount(moneys, quantity);
    quantity = commercial.quantity;
    const unitPrice = commercial.unitPrice;
    const lineTotal = commercial.lineTotal;

    // Drop absurd commercial rows (OCR money garbage / incomplete tokens).
    if ((lineTotal ?? 0) <= 0 && (unitPrice ?? 0) <= 0) continue;
    if ((unitPrice ?? 0) < 100 && (lineTotal ?? 0) < 100) continue;
    // Prefer lines whose description still looks like a product after cleanup.
    if (scoreDescription(description) < 12 && (lineTotal ?? 0) < 500) continue;

    const sl = hasSl ? Number(slMatch![1]) : nextSl;
    nextSl = Math.max(nextSl, sl + 1);

    // Look ahead for Batch / Expiry / Mfg on following rows (not a new product).
    let batch: string | null = null;
    let expRaw: string | null = null;
    let mfgRaw: string | null = null;
    for (let j = i + 1; j < Math.min(i + 5, rows.length); j++) {
      const peek = rows[j];
      if (SL_START.test(peek) && (peek.match(MONEY) || []).length >= 1) break;
      if (/^continued/i.test(peek)) break;
      const b = peek.match(BATCH_RE);
      if (b && !batch) batch = b[1];
      const e = peek.match(EXP_RE);
      if (e && !expRaw) expRaw = e[1];
      const m = peek.match(MFG_RE);
      if (m && !mfgRaw) mfgRaw = m[1];
    }

    const rowBatch = row.match(BATCH_RE);
    const rowExp = row.match(EXP_RE);
    if (rowBatch && !batch) batch = rowBatch[1];
    if (rowExp && !expRaw) expRaw = rowExp[1];

    const asOf = new Date().toISOString().slice(0, 10);
    let proposedLots = undefined as DocIntelligenceExtractedLine['proposedLots'];
    if (batch || expRaw || mfgRaw) {
      const lot = annotateProposedLot(
        materializeProposedLotDates(
          emptyProposedLot({
            batchNumber: batch,
            originalExpiryText: expRaw,
            originalMfgText: mfgRaw,
            quantity,
            uom,
            reviewStatus: 'EXTRACTED',
            fieldConfidence: 0.55,
          }),
          true,
        ),
        asOf,
      );
      if (expRaw && !lot.expiryDate) {
        const d = interpretLotDate(expRaw, { preferDmy: true });
        if (d?.iso && d.precision === 'DAY' && !d.ambiguous) {
          lot.expiryDate = d.iso;
          lot.expiryPrecision = 'DAY';
        }
      }
      proposedLots = [lot];
    }

    const lotConf =
      proposedLots?.[0]?.expiryDate && proposedLots[0].batchNumber
        ? 0.65
        : proposedLots?.length
          ? 0.5
          : undefined;
    if (proposedLots?.[0] && lotConf != null) {
      proposedLots[0] = { ...proposedLots[0], fieldConfidence: lotConf };
    }
    const descAlpha = (description.match(/[A-Za-z]/g) || []).length;
    const nameReadable = scoreDescription(description) >= 20;
    const lineFieldConfidence = Math.min(
      0.9,
      0.3 +
        (nameReadable ? 0.2 : 0) +
        (quantity != null ? 0.1 : 0) +
        (unitPrice != null && unitPrice > 0 ? 0.15 : 0) +
        (lineTotal != null && lineTotal > 0 ? 0.1 : 0) +
        Math.min(0.15, descAlpha / 50),
    );

    out.push({
      sourceLineNumber: sl,
      description,
      quantity,
      uom,
      unitPrice,
      lineTotal,
      proposedLots,
      raw: {
        layout: 'photo-invoice',
        source: row.slice(0, 240),
        fieldConfidence: lineFieldConfidence,
        nameScore: scoreDescription(description),
      },
    });
  }

  // De-dupe by SL + similar description; keep higher name score.
  const byKey = new Map<string, DocIntelligenceExtractedLine>();
  for (const line of out) {
    if (isFinancialSummaryLabel(line.description || '')) continue;
    const key = `${line.sourceLineNumber}|${(line.description || '').toLowerCase().slice(0, 28)}`;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, line);
      continue;
    }
    const prevScore = Number(prev.raw?.nameScore ?? 0);
    const nextScore = Number(line.raw?.nameScore ?? 0);
    if (nextScore > prevScore) byKey.set(key, line);
  }
  return filterProductLines([...byKey.values()]);
}

/** Merge photo-parser lots with applyProposedLotsToLines for label association. */
export function enrichPhotoInvoiceLots(
  text: string,
  lines: DocIntelligenceExtractedLine[],
): DocIntelligenceExtractedLine[] {
  if (!lines.length) return lines;
  const asOf = new Date().toISOString().slice(0, 10);
  return lines.map((line) => {
    // Per line: a lot split inside applyProposedLotsToLines must not shift later lines' lots.
    const fromApply = applyProposedLotsToLines(text, [line], { asOfDate: asOf, preferDmy: true }).lines.flatMap(
      (l) => l.proposedLots ?? [],
    );
    const existing = line.proposedLots ?? [];
    if (existing.some((p) => p.expiryDate || p.batchNumber) && fromApply.length === 0) return line;
    if (!fromApply.length) return line;
    const merged = existing.length
      ? existing.map((e, i) => {
          const a = fromApply[i] ?? fromApply[0];
          if (!a) return e;
          return annotateProposedLot(
            materializeProposedLotDates(
              {
                ...e,
                batchNumber: e.batchNumber ?? a.batchNumber,
                originalExpiryText: e.originalExpiryText ?? a.originalExpiryText,
                originalMfgText: e.originalMfgText ?? a.originalMfgText,
                expiryDate: e.expiryDate ?? a.expiryDate,
                manufacturingDate: e.manufacturingDate ?? a.manufacturingDate,
                expiryPrecision:
                  e.expiryPrecision !== 'UNKNOWN' ? e.expiryPrecision : a.expiryPrecision,
              },
              true,
            ),
            asOf,
          );
        })
      : fromApply;
    return normalizeLineProposedLots({ ...line, proposedLots: merged });
  });
}
