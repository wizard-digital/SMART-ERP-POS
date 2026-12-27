/**
 * Hybrid lot enrichment for PDFs that have selectable product rows but
 * image/drawn Batch / Mfg / Expiry text missing from the embedded stream.
 *
 * Strategy:
 * 1. Detect incomplete lot coverage on embedded extract.
 * 2. Rasterize only needed pages.
 * 3. OCR via existing localOcr (tesseract.js / CLI) — no second OCR engine.
 * 4. Parse Batch / Mfg Dt. / Expiry and associate to product lines.
 * 5. Merge without duplicating batches or inventing dates.
 */
import type {
  DocIntelligenceExtractedLine,
  DocIntelligenceExtractionResult,
  DocIntLotEnrichmentMeta,
  DocIntLotEnrichmentStatus,
} from '../../../../../shared/domain/documentIntelligenceSsot.js';
import { DOCINT_LOT_ENRICHMENT_REVISION } from '../../../../../shared/domain/documentIntelligenceSsot.js';
import {
  applyProposedLotsToLines,
  materializeProposedLotDates,
} from '../../../../../shared/domain/documentIntelligenceLotExtract.js';
import {
  annotateProposedLot,
  detectedLotSignals,
  emptyProposedLot,
  normalizeLineProposedLots,
  normalizeProposedLots,
  proposedLotQuantityAllocation,
  uniqueSourceLineNumbers,
} from '../../../../../shared/domain/documentIntelligenceLotSsot.js';
import { localOcr } from './ocr/localOcr.js';
import { recognizeImageBestEffort } from './ocr/recognizeImageBest.js';
import { pdfRasterAvailable, rasterizePdfPages } from './pdfPageRaster.js';
import { parseEmbeddedPdfFields } from './pdfEmbeddedTextParsers.js';

const LOT_LABEL_SIGNAL =
  /\b(?:Batch|Bach|Lot)\s*(?:No\.?|Number|#)?\s*[:.]|\bMfg(?:\s*Dt\.?)?\s*[:.]|\b(?:Expir(?:y|ation)?|Expiy|EXP|Exp\s*Date)\s*[:.]/i;

export function embeddedTextHasLotLabels(text: string): boolean {
  const t = text || '';
  const hasBatch = /\b(?:Batch|Bach|Lot)\s*(?:No\.?|Number|#)?\s*[:.]/i.test(t);
  const hasExp = /\b(?:Expir(?:y|ation)?|Expiy|EXP|Exp\s*Date)\s*[:.]/i.test(t);
  return hasBatch && hasExp;
}

export function lineHasUsableDocumentExpiry(line: DocIntelligenceExtractedLine): boolean {
  return (line.proposedLots ?? []).some(
    (p) =>
      (p.expiryPrecision === 'DAY' && p.expiryDate && !p.flags.includes('AMBIGUOUS_DATE')) ||
      Boolean(p.originalExpiryText && p.expiryDate),
  );
}

export function linesNeedLotEnrichment(lines: DocIntelligenceExtractedLine[]): boolean {
  if (!lines.length) return false;
  let withUsableExpiry = 0;
  for (const line of lines) {
    if (lineHasUsableDocumentExpiry(line)) withUsableExpiry += 1;
  }
  // Enrich when most product lines lack a usable document expiry.
  return withUsableExpiry < Math.max(1, Math.floor(lines.length * 0.5));
}

export function buildLotEnrichmentMeta(
  status: DocIntLotEnrichmentStatus,
  ocrPageCount?: number,
): DocIntLotEnrichmentMeta {
  return {
    revision: DOCINT_LOT_ENRICHMENT_REVISION,
    status,
    at: new Date().toISOString(),
    ocrPageCount,
  };
}

/**
 * True when staging extraction must run (or re-run) hybrid lot OCR.
 * Re-heals when revision is behind, or COMPLETE claim is inconsistent with lines.
 */
export function extractionNeedsLotHeal(
  extraction: Pick<DocIntelligenceExtractionResult, 'lines' | 'lotEnrichment'> | null | undefined,
): boolean {
  if (!extraction?.lines?.length) return false;
  // Lines read by the geometry table pass carry batch/expiry from under their own item; matching
  // page text by description would re-associate them.
  if (extraction.lines.some((l) => (l.raw as { photoTable?: unknown } | null | undefined)?.photoTable)) return false;
  if (extraction.lines.every((l) => l.raw?.layout === 'app-invoice' && l.raw?.textOnlyAppInvoice === true)) return false;
  const meta = extraction.lotEnrichment;
  const linesIncomplete = linesNeedLotEnrichment(extraction.lines);
  if (!meta || meta.revision !== DOCINT_LOT_ENRICHMENT_REVISION) {
    return linesIncomplete;
  }
  if (meta.status === 'COMPLETE' || meta.status === 'SKIPPED_COMPLETE') {
    // Self-heal corruption / partial saves that claimed complete but lost expiry.
    return linesIncomplete;
  }
  if (meta.status === 'UNAVAILABLE' || meta.status === 'SKIPPED_NOT_PDF') {
    return false;
  }
  return linesIncomplete;
}

function normalizeDesc(s: string): string {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function descMatchScore(a: string, b: string): number {
  const na = normalizeDesc(a);
  const nb = normalizeDesc(b);
  if (!na || !nb) return 0;
  if (na === nb) return 100;
  if (na.includes(nb) || nb.includes(na)) return 80;
  const ta = new Set(na.split(' ').filter((w) => w.length > 2));
  const tb = new Set(nb.split(' ').filter((w) => w.length > 2));
  if (!ta.size || !tb.size) return 0;
  let hit = 0;
  for (const w of ta) if (tb.has(w)) hit += 1;
  return Math.round((hit / Math.max(ta.size, tb.size)) * 70);
}

function mergeLotOntoLine(
  line: DocIntelligenceExtractedLine,
  donor: DocIntelligenceExtractedLine,
  asOf: string,
): DocIntelligenceExtractedLine {
  const incoming = donor.proposedLots ?? [];
  if (!incoming.length) return line;
  // Identity/dedupe/quantity rules live in the shared normalizer — existing lots win field ties.
  // Donor lot quantities are trusted only when they split exactly this line's quantity.
  const donorQtyTrusted =
    incoming.length > 1 && proposedLotQuantityAllocation(line.quantity, incoming).reason === 'BALANCED';
  const merged = normalizeProposedLots(
    [
      ...(line.proposedLots ?? []),
      ...incoming.map((lot) =>
        annotateProposedLot(
          materializeProposedLotDates({ ...lot, quantity: donorQtyTrusted ? lot.quantity : null }, true),
          asOf,
        ),
      ),
    ],
    line,
  );

  // Prefer donor description only when embedded description is empty.
  return {
    ...line,
    description: line.description || donor.description,
    // Keep commercial fields from embedded extract (qty/price) — do not overwrite with OCR noise.
    proposedLots: merged,
  };
}

/** OCR confusables folded (0/o, 1/l/i, 5/s) so `Amoxici11in 5OOmg` reads as `Amoxicillin 500mg`. */
function ocrFold(token: string): string {
  return token.replace(/o/g, '0').replace(/[il]/g, '1').replace(/s/g, '5');
}

/**
 * Token overlap tolerant of OCR misreads and abbreviations (`caps` ~ `capsules`), 0–100.
 * Used to pair OCR rows with text-layer rows — a shared printed line number is not evidence.
 */
function descTokens(s: string): { raw: string[]; folded: string[] } {
  const raw = normalizeDesc(s).split(' ').filter((w) => w.length > 2);
  return { raw, folded: raw.map(ocrFold) };
}

/** Strength / pack tokens (60mg vs 30mg) name different products, however similar the words. */
function strengthsConflict(a: string, b: string): boolean {
  const strengths = ({ raw, folded }: { raw: string[]; folded: string[] }) => folded.filter((_, i) => /\d/.test(raw[i]));
  const da = strengths(descTokens(a));
  const db = strengths(descTokens(b));
  const [few, many] = da.length <= db.length ? [da, db] : [db, da];
  return few.some((t) => !many.includes(t));
}

export function ocrDescriptionScore(a: string, b: string): number {
  const ta = descTokens(a).folded;
  const tb = descTokens(b).folded;
  if (!ta.length || !tb.length) return 0;
  if (ta.join(' ') === tb.join(' ')) return 100;
  if (strengthsConflict(a, b)) return 0;
  const same = (x: string, y: string) =>
    x === y || (Math.min(x.length, y.length) >= 4 && (x.startsWith(y) || y.startsWith(x)));
  const used = new Set<number>();
  let hit = 0;
  for (const x of ta) {
    const j = tb.findIndex((y, k) => !used.has(k) && same(x, y));
    if (j >= 0) {
      used.add(j);
      hit += 1;
    }
  }
  return Math.round((hit / Math.max(ta.length, tb.length)) * 90);
}

/** Short sizes and shades (A2 / A3, 15-40 / 45-80) distinguish products with the same name. */
function shortVariantsConflict(a: string, b: string): boolean {
  const tokens = (s: string) =>
    normalizeDesc(s)
      .split(' ')
      .filter((w) => w.length > 0 && w.length <= 2 && /\d/.test(w))
      .map(ocrFold);
  const da = tokens(a);
  const db = tokens(b);
  const [few, many] = da.length <= db.length ? [da, db] : [db, da];
  return few.some((t) => !many.includes(t));
}

function lotDescriptionsConflict(a: string, b: string): boolean {
  return strengthsConflict(a, b) || shortVariantsConflict(a, b);
}

/** Minimum description evidence before an OCR row's lots attach to a text-layer row. */
const OCR_PAIR_MIN_DESC = 45;

/**
 * Associate OCR-derived lot lines onto embedded commercial lines by
 * description / batch / source line number — never assign expiries sequentially
 * without product association.
 */
export function associateOcrLotsToProductLines(
  embeddedLines: DocIntelligenceExtractedLine[],
  ocrLines: DocIntelligenceExtractedLine[],
  asOf = new Date().toISOString().slice(0, 10),
): DocIntelligenceExtractedLine[] {
  const usedOcr = new Set<number>();
  // Reserve exact product descriptions before fuzzy rows can take them.
  const exactPairs = new Map<number, number>();
  for (const sameNumberOnly of [true, false]) {
    embeddedLines.forEach((line, li) => {
      if (exactPairs.has(li)) return;
      const d = normalizeDesc(line.description || '');
      if (!d) return;
      const idx = ocrLines.findIndex(
        (o, i) =>
          !usedOcr.has(i) &&
          normalizeDesc(o.description || '') === d &&
          (!sameNumberOnly ||
            (line.sourceLineNumber != null && line.sourceLineNumber === o.sourceLineNumber)),
      );
      if (idx >= 0) {
        exactPairs.set(li, idx);
        usedOcr.add(idx);
      }
    });
  }
  const out = embeddedLines.map((line, lineIndex) => {
    const exact = exactPairs.get(lineIndex);
    if (exact !== undefined) return mergeLotOntoLine(line, ocrLines[exact]!, asOf);
    let bestIdx = -1;
    let bestScore = 0;
    const lineBatch = (line.proposedLots ?? [])
      .map((p) => (p.batchNumber || '').trim().toLowerCase())
      .filter(Boolean);
    const code = (line.supplierProductCode || '').trim().toLowerCase();

    for (let i = 0; i < ocrLines.length; i++) {
      if (usedOcr.has(i)) continue;
      const o = ocrLines[i];
      const desc = lotDescriptionsConflict(line.description || '', o.description || '')
        ? 0
        : Math.max(
            descMatchScore(line.description || '', o.description || ''),
            ocrDescriptionScore(line.description || '', o.description || ''),
          );
      const oBatches = (o.proposedLots ?? [])
        .map((p) => (p.batchNumber || '').trim().toLowerCase())
        .filter(Boolean);
      const idEvidence =
        (code && oBatches.includes(code) ? 50 : 0) + (lineBatch.some((b) => oBatches.includes(b)) ? 50 : 0);
      // A shared printed number only breaks ties between rows that already match on evidence.
      if (desc < OCR_PAIR_MIN_DESC && idEvidence === 0) continue;
      let score = desc + idEvidence;
      if (line.sourceLineNumber != null && line.sourceLineNumber === o.sourceLineNumber) score += 10;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }

    if (bestIdx < 0) return line;
    usedOcr.add(bestIdx);
    return mergeLotOntoLine(line, ocrLines[bestIdx], asOf);
  });

  // Append OCR-only product lines that were not associated (continued pages with missing SL).
  for (let i = 0; i < ocrLines.length; i++) {
    if (usedOcr.has(i)) continue;
    const o = ocrLines[i];
    if (!(o.proposedLots ?? []).some((p) => detectedLotSignals(p).detected)) continue;
    // Skip if the product is already present (OCR misreads and abbreviations included).
    const dup = out.some(
      (l) =>
        !shortVariantsConflict(l.description || '', o.description || '') &&
        (descMatchScore(l.description || '', o.description || '') >= 100 ||
          ocrDescriptionScore(l.description || '', o.description || '') >= 60),
    );
    if (dup) continue;
    out.push(
      normalizeLineProposedLots({
        ...o,
        proposedLots: (o.proposedLots ?? []).map((p) =>
          annotateProposedLot(materializeProposedLotDates(p, true), asOf),
        ),
      }),
    );
  }

  return out;
}

export interface HybridLotEnrichmentResult {
  lines: DocIntelligenceExtractedLine[];
  warnings: string[];
  ocrPageCount: number;
  ocrTextPreview: string | null;
  status: DocIntLotEnrichmentStatus;
}

export interface FullPdfOcrResult {
  text: string;
  warnings: string[];
  pageCount: number;
  meanConfidence: number | null;
  /** Layout-aware lines from page OCR (preferred over text-only parse when present). */
  layoutLines?: DocIntelligenceExtractedLine[];
}

/**
 * Image-only / scanned PDFs have no selectable text. Rasterize each page and OCR
 * with the existing local OCR engine (never send the raw PDF buffer to tesseract.js).
 */
function pageOcrEnabled(): boolean {
  const v = String(process.env.DOCINT_PAGE_OCR || '1').toLowerCase();
  return !(v === '0' || v === 'false' || v === 'no' || v === 'off');
}

export async function ocrEntirePdfToText(
  pdfBuffer: Buffer,
  opts?: { maxPages?: number; scale?: number },
): Promise<FullPdfOcrResult> {
  const warnings: string[] = [];
  if (!pageOcrEnabled()) {
    return {
      text: '',
      warnings: ['Page OCR skipped (DOCINT_PAGE_OCR=0).'],
      pageCount: 0,
      meanConfidence: null,
    };
  }
  if (!(await pdfRasterAvailable())) {
    return {
      text: '',
      warnings: [
        'Scanned PDF has no embedded text and page render is unavailable — upload page photos or install PDF render support.',
      ],
      pageCount: 0,
      meanConfidence: null,
    };
  }
  if (!(await localOcr.isAvailable())) {
    return {
      text: '',
      warnings: [
        'Scanned PDF has no embedded text. Enable on-host OCR to read page images (values were not invented).',
      ],
      pageCount: 0,
      meanConfidence: null,
    };
  }

  // Higher scale for phone photos — sharper product names / qty / rate glyphs.
  let pages: Awaited<ReturnType<typeof rasterizePdfPages>>;
  try {
    pages = await rasterizePdfPages(pdfBuffer, {
      maxPages: opts?.maxPages ?? 40,
      scale: opts?.scale ?? 3.2,
    });
  } catch (err) {
    return {
      text: '',
      warnings: [
        `The PDF pages could not be drawn for reading (${err instanceof Error ? err.message : String(err)}). The file may be damaged; upload it again or a photo of each page.`,
      ],
      pageCount: 0,
      meanConfidence: null,
    };
  }
  const pageTexts: string[] = [];
  let meanSum = 0;
  let meanN = 0;
  for (const page of pages) {
    const signatures = new Map<string, string>();
    const signature = (text: string): string => {
      const cached = signatures.get(text);
      if (cached !== undefined) return cached;
      let value = '';
      try {
        const fields = parseEmbeddedPdfFields(text, 'scanned.pdf');
        const lines = fields.lines;
        if (
          lines.length > 0 &&
          lines.every(
            (l) =>
              Boolean(l.description?.trim()) &&
              l.quantity != null &&
              l.unitPrice != null &&
              l.lineTotal != null &&
              Math.abs(l.quantity * l.unitPrice - l.lineTotal) <= 0.01 * Math.max(1, Math.abs(l.quantity)),
          )
        ) {
          value = JSON.stringify({
            number: fields.externalDocumentNumber,
            total: fields.total,
            lines: lines.map((l) => [
              normalizeDesc(l.description || ''),
              l.quantity,
              l.uom ?? null,
              l.unitPrice,
              l.lineTotal,
              (l.proposedLots ?? []).map((p) => [p.batchNumber ?? null, p.expiryDate ?? null]),
            ]),
          });
        }
      } catch {
        value = '';
      }
      signatures.set(text, value);
      return value;
    };
    const ocr = await recognizeImageBestEffort(page.png, 'image/png', {
      sufficient: (pass, previous) => {
        if ((pass.confidence ?? 0) < 85) return false;
        const current = signature(pass.text);
        return Boolean(
          current &&
            previous.some(
              (p) => p.variant !== pass.variant && (p.confidence ?? 0) >= 85 && signature(p.text) === current,
            ),
        );
      },
    });
    warnings.push(...ocr.warnings.filter((w) => !/OCR engine:/i.test(w)));
    if (ocr.meanConfidence != null) {
      meanSum += ocr.meanConfidence;
      meanN += 1;
    }
    if (ocr.text?.trim()) {
      pageTexts.push(`-- ${page.pageNumber} of ${pages.length} --\n${ocr.text.trim()}`);
    }
  }
  const text = pageTexts.join('\n\n');
  const meanConfidence = meanN ? meanSum / meanN : null;
  // Parse layout lines from combined OCR text (photo invoice table + Batch/Expiry under products).
  let layoutLines: DocIntelligenceExtractedLine[] | undefined;
  if (text.trim()) {
    try {
      const fields = parseEmbeddedPdfFields(text, 'scanned.pdf');
      if (fields.lines.length) layoutLines = fields.lines;
    } catch {
      /* text parse optional */
    }
  }
  if (!text) {
    warnings.push(
      `No readable text after OCR on ${pages.length} page image(s). Upload a clearer photo; values were not invented.`,
    );
  } else {
    warnings.push(
      `Scanned PDF: used on-host page OCR across ${pages.length} page(s) (no embedded text layer).`,
    );
    if (layoutLines?.length) {
      warnings.push(`Photo/scan parse recovered ${layoutLines.length} product line(s).`);
    }
    if (meanConfidence != null && meanConfidence < 45) {
      warnings.push(
        'Page photo OCR confidence is low (blur, glare, or angle). Prefer a flat, well-lit capture or a digital PDF — values were not invented.',
      );
    }
  }
  return {
    text,
    warnings,
    pageCount: pages.length,
    meanConfidence,
    layoutLines,
  };
}

/**
 * When embedded PDF text lacks Batch/Mfg/Expiry labels (or lines lack usable expiry),
 * rasterize pages and OCR with the existing local OCR engine, then merge lots.
 */
function applyLotTextToLines(
  ocrCombined: string,
  lines: DocIntelligenceExtractedLine[],
  filename: string | null | undefined,
  asOf: string,
  meanOcr: number | null,
  warnings: string[],
): DocIntelligenceExtractedLine[] {
  const ocrFields = parseEmbeddedPdfFields(ocrCombined, filename);
  const loted = applyProposedLotsToLines(
    ocrCombined,
    ocrFields.lines.length ? ocrFields.lines : lines,
    {
      asOfDate: asOf,
      preferDmy: true,
      // Soft page confidence: retain field values; flag for confirmation.
      meanOcrConfidence: meanOcr,
    },
  );
  warnings.push(...loted.warnings);

  let merged = associateOcrLotsToProductLines(lines, loted.lines, asOf);

  // Prefer OCR commercial rows only when they recover substantially more products —
  // never silently collapse many embedded/photo lines down to one OCR row.
  if (ocrFields.lines.length > merged.length * 1.2) {
    const byDesc = new Map(
      merged.map((l) => [normalizeDesc(l.description || '').slice(0, 40), l] as const),
    );
    merged = ocrFields.lines.map((ol) => {
      const key = normalizeDesc(ol.description || '').slice(0, 40);
      const emb = byDesc.get(key);
      if (!emb) {
        return normalizeLineProposedLots({
          ...ol,
          proposedLots:
            loted.lines.find(
              (x) => x === ol || descMatchScore(x.description || '', ol.description || '') >= 70,
            )?.proposedLots ?? ol.proposedLots,
        });
      }
      // Base = embedded line's already-associated lots; OCR row is the donor (never self-merge).
      return mergeLotOntoLine(
        {
          ...ol,
          unitPrice: emb.unitPrice ?? ol.unitPrice,
          lineTotal: emb.lineTotal ?? ol.lineTotal,
          quantity: emb.quantity ?? ol.quantity,
          uom: emb.uom ?? ol.uom,
          supplierProductCode: emb.supplierProductCode ?? ol.supplierProductCode,
          proposedLots: emb.proposedLots,
        },
        ol,
        asOf,
      );
    });
    merged = associateOcrLotsToProductLines(merged, loted.lines, asOf);
  } else if (ocrFields.lines.length > 0 && ocrFields.lines.length < merged.length * 0.5) {
    // Weak re-parse must not replace a fuller table — keep commercial rows, merge lots only.
    warnings.push(
      `Kept ${merged.length} product lines; secondary OCR table had only ${ocrFields.lines.length} row(s).`,
    );
  }
  // OCR-only rows carry the printed SL, which can collide with the text layer's sequential numbers.
  return uniqueSourceLineNumbers(merged.map((l) => normalizeLineProposedLots(l))).lines;
}

export async function enrichPdfLinesWithPageOcr(args: {
  pdfBuffer: Buffer;
  embeddedText: string;
  lines: DocIntelligenceExtractedLine[];
  filename?: string | null;
  pageCount?: number;
  /** When full-page OCR already ran, reuse that text — do not re-rasterize. */
  reusePageOcrText?: string | null;
  meanOcrConfidence?: number | null;
}): Promise<HybridLotEnrichmentResult> {
  const warnings: string[] = [];
  const asOf = new Date().toISOString().slice(0, 10);

  if (!args.lines.length) {
    return {
      lines: args.lines,
      warnings,
      ocrPageCount: 0,
      ocrTextPreview: null,
      status: 'SKIPPED_COMPLETE',
    };
  }
  // Skip visual OCR when lines already have usable document expiry (re-open / draft GR).
  if (!linesNeedLotEnrichment(args.lines)) {
    return {
      lines: args.lines,
      warnings,
      ocrPageCount: 0,
      ocrTextPreview: null,
      status: 'SKIPPED_COMPLETE',
    };
  }

  // Reuse existing page OCR text (scanned PDF path) — avoid double raster + duplicate warnings.
  const reused = (args.reusePageOcrText || '').trim();
  if (reused && (LOT_LABEL_SIGNAL.test(reused) || embeddedTextHasLotLabels(reused))) {
    const merged = applyLotTextToLines(
      reused,
      args.lines,
      args.filename,
      asOf,
      args.meanOcrConfidence ?? null,
      warnings,
    );
    const enrichedCount = merged.filter((l) =>
      (l.proposedLots ?? []).some((p) => p.expiryDate || p.originalExpiryText || p.batchNumber),
    ).length;
    warnings.push(
      `Batch/expiry associated on ${enrichedCount} of ${merged.length} product line(s) from existing page OCR (no re-scan).`,
    );
    const status: DocIntLotEnrichmentStatus = linesNeedLotEnrichment(merged)
      ? 'UNAVAILABLE'
      : 'COMPLETE';
    return {
      lines: merged,
      warnings,
      ocrPageCount: args.pageCount ?? 0,
      ocrTextPreview: reused.slice(0, 4000),
      status,
    };
  }

  // The full-page scan already read this document and found no lot labels.
  if (reused && !LOT_LABEL_SIGNAL.test(reused) && !embeddedTextHasLotLabels(args.embeddedText)) {
    warnings.push(
      'Page OCR did not find Batch/Mfg/Expiry labels — confirm lots from the document image; values were not invented.',
    );
    return {
      lines: args.lines,
      warnings,
      ocrPageCount: args.pageCount ?? 0,
      ocrTextPreview: reused.slice(0, 2000),
      status: 'UNAVAILABLE',
    };
  }

  // Embedded text already has lot labels — associate without rasterizing.
  if (embeddedTextHasLotLabels(args.embeddedText)) {
    const merged = applyLotTextToLines(
      args.embeddedText,
      args.lines,
      args.filename,
      asOf,
      null,
      warnings,
    );
    const enrichedCount = merged.filter((l) =>
      (l.proposedLots ?? []).some((p) => p.expiryDate || p.originalExpiryText || p.batchNumber),
    ).length;
    warnings.push(
      `Batch/expiry associated on ${enrichedCount} of ${merged.length} product line(s) from document text.`,
    );
    const status: DocIntLotEnrichmentStatus = linesNeedLotEnrichment(merged)
      ? 'UNAVAILABLE'
      : 'COMPLETE';
    return {
      lines: merged,
      warnings,
      ocrPageCount: 0,
      ocrTextPreview: args.embeddedText.slice(0, 2000),
      status,
    };
  }

  if (!pageOcrEnabled()) {
    return {
      lines: args.lines,
      warnings: ['Lot page OCR skipped (DOCINT_PAGE_OCR=0).'],
      ocrPageCount: 0,
      ocrTextPreview: null,
      status: 'UNAVAILABLE',
    };
  }
  if (!(await pdfRasterAvailable())) {
    warnings.push(
      'Batch/Mfg/Expiry appear incomplete in embedded text, but PDF page render is unavailable — confirm lots in review.',
    );
    return {
      lines: args.lines,
      warnings,
      ocrPageCount: 0,
      ocrTextPreview: null,
      status: 'UNAVAILABLE',
    };
  }
  if (!(await localOcr.isAvailable())) {
    warnings.push(
      'Batch/Mfg/Expiry missing from selectable text. Enable on-host OCR to read them from page images (values were not invented).',
    );
    return {
      lines: args.lines,
      warnings,
      ocrPageCount: 0,
      ocrTextPreview: null,
      status: 'UNAVAILABLE',
    };
  }

  warnings.push(
    'Embedded PDF text lacked Batch/Mfg/Expiry labels — running visual OCR on page images for lot fields only.',
  );

  const pages = await rasterizePdfPages(args.pdfBuffer, {
    maxPages: Math.min(args.pageCount || 40, 40),
    scale: 2.5,
  });
  const pageTexts: string[] = [];
  let meanConfSum = 0;
  let meanConfN = 0;

  const embeddedPages = args.embeddedText.split('\f');
  for (const page of pages) {
    const pageEmbedded =
      pages.length === 1
        ? args.embeddedText
        : embeddedPages.length >= pages.length
          ? embeddedPages[page.pageNumber - 1] ?? ''
          : '';
    let expected = args.lines;
    if (pages.length > 1) {
      const normalizedPage = ` ${normalizeDesc(pageEmbedded)} `;
      expected = pageEmbedded
        ? args.lines.filter((l) => {
            const d = normalizeDesc(l.description || '');
            return d.length > 0 && normalizedPage.includes(` ${d} `);
          })
        : [];
    }
    const ocr = await recognizeImageBestEffort(page.png, 'image/png', {
      sufficient: (pass, previous) => {
        if (!pass.text.trim()) return false;
        const all = [...previous, pass];
        // Two different readings of a clear page found no trace of batch or expiry information.
        const noLotSignal = (text: string) =>
          !/\b(?:batch\w*|bach|lot\w*|b\.?\s*no|mfg|manufactur\w*|exp\w*|use\s*before|best\s*before)\b/i.test(text);
        if (
          all.length >= 2 &&
          all.every((p) => (p.confidence ?? 0) >= 75 && p.text.trim().length >= 40 && noLotSignal(p.text))
        ) {
          return true;
        }
        if ((pass.confidence ?? 0) < 70 || !LOT_LABEL_SIGNAL.test(pass.text)) return false;

        let relevant = expected;
        if (pages.length > 1 && !pageEmbedded) {
          const normalized = ` ${normalizeDesc(pass.text)} `;
          relevant = args.lines.filter((l) => {
            const d = normalizeDesc(l.description || '');
            return d.length > 0 && normalized.includes(` ${d} `);
          });
        }
        if (!relevant.length) return false;
        try {
          const merged = applyLotTextToLines(
            `-- ${page.pageNumber} of ${pages.length} --\n${pass.text}`,
            args.lines,
            args.filename,
            asOf,
            pass.confidence,
            [],
          );
          if (merged.length !== args.lines.length) return false;
          const complete = relevant.every((line) => {
            const matches = merged.filter(
              (m) => m.sourceLineNumber === line.sourceLineNumber && normalizeDesc(m.description || '') === normalizeDesc(line.description || ''),
            );
            if (matches.length !== 1) return false;
            const m = matches[0]!;
            const lots = m.proposedLots ?? [];
            return (
              lots.length > 0 &&
              lots.every(
                (lot) =>
                  Boolean(lot.batchNumber && lot.expiryDate) &&
                  !lot.flags.includes('AMBIGUOUS_DATE') &&
                  !lot.flags.includes('ASSOCIATION_AMBIGUOUS'),
              ) &&
              lineHasUsableDocumentExpiry(m)
            );
          });
          if (!complete) return false;
          // Every batch printed on the page must be represented; otherwise another pass may find more.
          const printedBatches = [...pass.text.matchAll(/\b(?:Batch|Lot)\s*(?:No\.?|Number|#)?\s*[:.]\s*([A-Za-z0-9/-]+)/gi)]
            .map((m) => m[1]!.toLowerCase());
          const knownBatches = new Set(
            merged.flatMap((l) => (l.proposedLots ?? []).map((p) => String(p.batchNumber || '').toLowerCase())),
          );
          return printedBatches.every((b) => knownBatches.has(b));
        } catch {
          return false;
        }
      },
    });
    warnings.push(...ocr.warnings.filter((w) => !/OCR engine:/i.test(w)));
    if (ocr.meanConfidence != null) {
      meanConfSum += ocr.meanConfidence;
      meanConfN += 1;
    }
    if (ocr.text) {
      pageTexts.push(`-- ${page.pageNumber} of ${pages.length} --\n${ocr.text}`);
    }
  }

  const ocrCombined = pageTexts.join('\n\n');
  if (!ocrCombined.trim()) {
    warnings.push('Page OCR returned no text — lot fields remain for review; nothing was invented.');
    return {
      lines: args.lines,
      warnings,
      ocrPageCount: pages.length,
      ocrTextPreview: null,
      status: 'UNAVAILABLE',
    };
  }
  if (!LOT_LABEL_SIGNAL.test(ocrCombined)) {
    warnings.push(
      'Page OCR did not find Batch/Mfg/Expiry labels — confirm lots from the document image; values were not invented.',
    );
    return {
      lines: args.lines,
      warnings,
      ocrPageCount: pages.length,
      ocrTextPreview: ocrCombined.slice(0, 2000),
      status: 'UNAVAILABLE',
    };
  }

  const meanOcr = meanConfN ? meanConfSum / meanConfN : null;
  const merged = applyLotTextToLines(
    ocrCombined,
    args.lines,
    args.filename,
    asOf,
    meanOcr,
    warnings,
  );

  const enrichedCount = merged.filter((l) =>
    (l.proposedLots ?? []).some((p) => p.expiryDate || p.originalExpiryText || p.batchNumber),
  ).length;
  warnings.push(
    `Visual lot OCR associated batch/expiry on ${enrichedCount} of ${merged.length} product line(s) across ${pages.length} page(s).`,
  );

  const status: DocIntLotEnrichmentStatus = linesNeedLotEnrichment(merged)
    ? 'UNAVAILABLE'
    : 'COMPLETE';

  return {
    lines: merged,
    warnings,
    ocrPageCount: pages.length,
    ocrTextPreview: ocrCombined.slice(0, 4000),
    status,
  };
}

/** Test helper: seed a proposed lot without inventing dates. */
export function seedBatchOnlyLot(
  batchNumber: string,
  line: DocIntelligenceExtractedLine,
  asOf = new Date().toISOString().slice(0, 10),
): DocIntelligenceExtractedLine {
  return {
    ...line,
    proposedLots: [
      annotateProposedLot(
        materializeProposedLotDates(
          emptyProposedLot({
            batchNumber,
            quantity: line.quantity ?? null,
            uom: line.uom ?? null,
            reviewStatus: 'EXTRACTED',
            fieldConfidence: 0.6,
          }),
          true,
        ),
        asOf,
      ),
    ],
  };
}
