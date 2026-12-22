/**
 * Layout-aware invoice extraction from tesseract word/line boxes.
 * Associates Batch/Expiry under product rows using vertical proximity — no invented values.
 */
import { createWorker, type Worker } from 'tesseract.js';
import { preprocessImageForOcr } from './imagePreprocess.js';
import { imageHeaderProblem } from './imageHeaderGuard.js';
import {
  dropNoiseBeforeDate,
  materializeProposedLotDates,
  OCR_DATE_LABEL_NOISE,
  OCR_MFG_DT_VARIANT,
} from '../../../../../../shared/domain/documentIntelligenceLotExtract.js';
import {
  annotateProposedLot,
  emptyProposedLot,
  interpretLotDate,
} from '../../../../../../shared/domain/documentIntelligenceLotSsot.js';
import type { DocIntelligenceExtractedLine } from '../../../../../../shared/domain/documentIntelligenceSsot.js';
import { filterProductLines } from '../../../../../../shared/domain/documentIntelligenceSummarySsot.js';

const LAYOUT_DATE_VALUE = String.raw`\s*[:.\-]*\s*(${OCR_DATE_LABEL_NOISE}[A-Za-z0-9][A-Za-z0-9.\-\/ ]{3,24})`;
const LAYOUT_EXP_RE = new RegExp(String.raw`\bexpir(?:y|ation)?` + LAYOUT_DATE_VALUE, 'i');
const LAYOUT_MFG_RE = new RegExp(String.raw`\b(?:mfg(?:\s*dt\.?)?|${OCR_MFG_DT_VARIANT})` + LAYOUT_DATE_VALUE, 'i');

type BoxWord = { text: string; conf: number; x0: number; y0: number; x1: number; y1: number };

let workerPromise: Promise<Worker> | null = null;

async function getWorker(): Promise<Worker> {
  if (!workerPromise) {
    // errorHandler: tesseract.js otherwise re-throws a failed job as an uncaught exception.
    workerPromise = createWorker('eng', 1, { logger: () => undefined, errorHandler: () => undefined }).catch((e) => {
      workerPromise = null;
      throw e;
    });
  }
  return workerPromise;
}

function parseMoneyToken(t: string): number | null {
  const m = String(t).replace(/[^\d.,]/g, '').match(/^[\d,]+(?:\.\d{1,2})?$/);
  if (!m) return null;
  const n = Number(m[0].replace(/,/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
}

function clusterRows(words: BoxWord[], yTol: number): BoxWord[][] {
  const sorted = [...words].sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  const rows: BoxWord[][] = [];
  for (const w of sorted) {
    const last = rows[rows.length - 1];
    if (!last) {
      rows.push([w]);
      continue;
    }
    const mid = last.reduce((s, x) => s + (x.y0 + x.y1) / 2, 0) / last.length;
    const wy = (w.y0 + w.y1) / 2;
    if (Math.abs(wy - mid) <= yTol) last.push(w);
    else rows.push([w]);
  }
  for (const r of rows) r.sort((a, b) => a.x0 - b.x0);
  return rows;
}

function rowText(row: BoxWord[]): string {
  return row.map((w) => w.text).join(' ').replace(/\s+/g, ' ').trim();
}

export interface LayoutExtractResult {
  text: string;
  lines: DocIntelligenceExtractedLine[];
  warnings: string[];
  meanConfidence: number | null;
  pageNumber: number;
}

/**
 * OCR one page image with boxes; emit commercial lines + Batch/Expiry associations.
 */
export async function extractInvoiceLayoutFromPageImage(
  pngBuffer: Buffer,
  pageNumber: number,
): Promise<LayoutExtractResult> {
  const warnings: string[] = [];
  const headerProblem = imageHeaderProblem(pngBuffer);
  if (headerProblem) {
    return { text: '', lines: [], warnings: [`Layout OCR skipped: ${headerProblem}`], meanConfidence: null, pageNumber };
  }
  let work = pngBuffer;
  try {
    const pre = await preprocessImageForOcr(pngBuffer, { upscale: 1.35, maxWidth: 1800 });
    work = pre.png;
    warnings.push(...pre.warnings);
  } catch (err) {
    warnings.push(`Layout OCR preprocess skipped: ${err instanceof Error ? err.message : String(err)}`);
  }

  const worker = await getWorker();
  await worker.setParameters({ tessedit_pageseg_mode: '6' as never });
  const result = await worker.recognize(Buffer.from(work));
  const wordsRaw =
    (
      result.data as {
        words?: Array<{
          text: string;
          confidence: number;
          bbox: { x0: number; y0: number; x1: number; y1: number };
        }>;
      }
    ).words ?? [];
  const words: BoxWord[] = wordsRaw
    .map((w) => ({
      text: String(w.text || '').trim(),
      conf: Number(w.confidence) || 0,
      x0: w.bbox.x0,
      y0: w.bbox.y0,
      x1: w.bbox.x1,
      y1: w.bbox.y1,
    }))
    .filter((w) => w.text.length > 0);

  const pageH = Math.max(...words.map((w) => w.y1), 1);
  const yTol = Math.max(10, pageH * 0.012);
  const rows = clusterRows(words, yTol);
  const text = rows.map(rowText).join('\n');
  const confs = words.map((w) => w.conf).filter((c) => c >= 0);
  const meanConfidence = confs.length ? confs.reduce((a, b) => a + b, 0) / confs.length : null;

  const asOf = new Date().toISOString().slice(0, 10);
  const lines: DocIntelligenceExtractedLine[] = [];
  let nextSl = 1;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const rt = rowText(row);
    if (/^(?:grand\s+)?total\b/i.test(rt) && lines.length > 0) break;
    if (/^continued/i.test(rt)) continue;

    const moneyFromText = [...rt.matchAll(/([\d,]+\.\d{2})/g)]
      .map((m) => Number(m[1].replace(/,/g, '')))
      .filter((n) => Number.isFinite(n) && n > 0);
    const amounts = moneyFromText.length
      ? moneyFromText
      : row.map((w) => parseMoneyToken(w.text)).filter((n): n is number => n != null);

    const sl = rt.match(/^(\d{1,3})\b/);
    const batchOnly = /^\s*batch\s*[:.]/i.test(rt);
    const expOnly = /^\s*expir/i.test(rt);
    const mfgOnly = /^\s*mfg/i.test(rt);

    if (batchOnly || expOnly || mfgOnly) {
      const prev = lines[lines.length - 1];
      if (!prev) continue;
      const batch = rt.match(/\bbatch\s*[:.\-]*\s*([A-Za-z0-9][A-Za-z0-9._\-\/]{1,24})/i)?.[1] ?? null;
      const exp = dropNoiseBeforeDate(rt.match(LAYOUT_EXP_RE)?.[1]?.trim() ?? null);
      const mfg = dropNoiseBeforeDate(rt.match(LAYOUT_MFG_RE)?.[1]?.trim() ?? null);
      const base = prev.proposedLots?.[0] ?? emptyProposedLot({ quantity: prev.quantity, uom: prev.uom });
      let nextLot = annotateProposedLot(
        materializeProposedLotDates(
          {
            ...base,
            batchNumber: batch || base.batchNumber,
            originalExpiryText: exp || base.originalExpiryText,
            originalMfgText: mfg || base.originalMfgText,
            reviewStatus: 'EXTRACTED',
            fieldConfidence: 0.55,
            sourcePage: pageNumber,
          },
          true,
        ),
        asOf,
      );
      if (exp && !nextLot.expiryDate) {
        const d = interpretLotDate(exp, { preferDmy: true });
        if (d?.iso && !d.ambiguous && d.precision === 'DAY') {
          nextLot = { ...nextLot, expiryDate: d.iso, expiryPrecision: 'DAY' };
        }
      }
      prev.proposedLots = [nextLot];
      continue;
    }

    if (amounts.length < 1) continue;
    if (!sl && amounts.length < 2 && !/[A-Za-z]{4,}/.test(rt)) continue;

    let desc = rt
      .replace(/^(\d{1,3})\b[.)\s]*/, '')
      .replace(/([\d,]+\.\d{2})/g, ' ')
      .replace(/\b\d+(?:\.\d+)?\s*(?:PA|PC|BC|BX|PKT|TAB|CAPS?)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (desc.length < 4 || /^(batch|expiry|quantity|rate|amount|disc)/i.test(desc)) continue;

    const qtyUom = rt.match(/\b(\d+(?:\.\d+)?)\s*(PA|PC|BC|BX|PKT|TAB|CAPS?|AMPS?)\b/i);
    const quantity = qtyUom ? Number(qtyUom[1]) : null;
    const uom = qtyUom ? qtyUom[2] : null;
    const unitPrice = amounts.length >= 2 ? amounts[amounts.length - 2] : amounts[0];
    const lineTotal = amounts.length >= 2 ? amounts[amounts.length - 1] : amounts[0];
    const sourceLineNumber = sl ? Number(sl[1]) : nextSl;
    nextSl = Math.max(nextSl, sourceLineNumber + 1);

    let batch: string | null = null;
    let expRaw: string | null = null;
    let mfgRaw: string | null = null;
    for (let j = i + 1; j < Math.min(i + 4, rows.length); j++) {
      const peek = rowText(rows[j]);
      if (/^\d{1,3}\b/.test(peek) && /[\d,]+\.\d{2}/.test(peek)) break;
      const b = peek.match(/\bbatch\s*[:.\-]*\s*([A-Za-z0-9][A-Za-z0-9._\-\/]{1,24})/i);
      const e = peek.match(LAYOUT_EXP_RE);
      const m = peek.match(LAYOUT_MFG_RE);
      if (b && !batch) batch = b[1];
      if (e && !expRaw) expRaw = dropNoiseBeforeDate(e[1].trim());
      if (m && !mfgRaw) mfgRaw = dropNoiseBeforeDate(m[1].trim());
    }

    let proposedLots: DocIntelligenceExtractedLine['proposedLots'];
    if (batch || expRaw || mfgRaw) {
      let lot = annotateProposedLot(
        materializeProposedLotDates(
          emptyProposedLot({
            batchNumber: batch,
            originalExpiryText: expRaw,
            originalMfgText: mfgRaw,
            quantity,
            uom,
            reviewStatus: 'EXTRACTED',
            fieldConfidence: 0.55,
            sourcePage: pageNumber,
          }),
          true,
        ),
        asOf,
      );
      if (expRaw && !lot.expiryDate) {
        const d = interpretLotDate(expRaw, { preferDmy: true });
        if (d?.iso && !d.ambiguous && d.precision === 'DAY') {
          lot = { ...lot, expiryDate: d.iso, expiryPrecision: 'DAY' };
        }
      }
      proposedLots = [lot];
    }

    lines.push({
      sourceLineNumber,
      description: desc,
      quantity,
      uom,
      unitPrice,
      lineTotal,
      proposedLots,
      raw: { layout: 'ocr-layout', source: rt.slice(0, 240), page: pageNumber },
    });
  }

  return { text, lines: filterProductLines(lines), warnings, meanConfidence, pageNumber };
}
