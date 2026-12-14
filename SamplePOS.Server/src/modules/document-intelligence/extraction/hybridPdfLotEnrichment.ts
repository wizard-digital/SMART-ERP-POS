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
  const existing = [...(line.proposedLots ?? [])];
  const incoming = [...(donor.proposedLots ?? [])];
  if (!incoming.length) return line;

  const merged = [...existing];
  for (const lot of incoming) {
    const batch = (lot.batchNumber || '').trim().toLowerCase();
    const dupIdx = merged.findIndex(
      (p) => batch && (p.batchNumber || '').trim().toLowerCase() === batch,
    );
    if (dupIdx >= 0) {
      const prev = merged[dupIdx];
      merged[dupIdx] = annotateProposedLot(
        materializeProposedLotDates(
          {
            ...prev,
            batchNumber: prev.batchNumber ?? lot.batchNumber,
            originalExpiryText: prev.originalExpiryText ?? lot.originalExpiryText,
            originalMfgText: prev.originalMfgText ?? lot.originalMfgText,
            expiryDate: prev.expiryDate ?? lot.expiryDate,
            manufacturingDate: prev.manufacturingDate ?? lot.manufacturingDate,
            expiryPrecision:
              prev.expiryPrecision !== 'UNKNOWN' ? prev.expiryPrecision : lot.expiryPrecision,
            quantity: prev.quantity ?? lot.quantity ?? line.quantity ?? null,
            uom: prev.uom ?? lot.uom ?? line.uom ?? null,
            sourcePage: prev.sourcePage ?? lot.sourcePage,
            fieldConfidence: Math.max(prev.fieldConfidence ?? 0, lot.fieldConfidence ?? 0),
            reviewStatus: prev.reviewStatus === 'EXTRACTED' ? prev.reviewStatus : lot.reviewStatus,
            flags: [...new Set([...prev.flags, ...lot.flags])],
          },
          true,
        ),
        asOf,
      );
    } else if (detectedLotSignals(lot).detected) {
      merged.push(
        annotateProposedLot(
          materializeProposedLotDates(
            {
              ...lot,
              quantity: lot.quantity ?? line.quantity ?? null,
              uom: lot.uom ?? line.uom ?? null,
            },
            true,
          ),
          asOf,
        ),
      );
    }
  }

  // Prefer donor description only when embedded description is empty.
  return {
    ...line,
    description: line.description || donor.description,
    // Keep commercial fields from embedded extract (qty/price) — do not overwrite with OCR noise.
    proposedLots: merged.filter((l) => detectedLotSignals(l).detected),
  };
}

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
  const out = embeddedLines.map((line) => {
    let bestIdx = -1;
    let bestScore = 0;
    const lineBatch = (line.proposedLots ?? [])
      .map((p) => (p.batchNumber || '').trim().toLowerCase())
      .filter(Boolean);
    const code = (line.supplierProductCode || '').trim().toLowerCase();

    for (let i = 0; i < ocrLines.length; i++) {
      if (usedOcr.has(i)) continue;
      const o = ocrLines[i];
      let score = descMatchScore(line.description || '', o.description || '');
      if (
        line.sourceLineNumber != null &&
        o.sourceLineNumber != null &&
        line.sourceLineNumber === o.sourceLineNumber
      ) {
        score += 40;
      }
      const oBatches = (o.proposedLots ?? [])
        .map((p) => (p.batchNumber || '').trim().toLowerCase())
        .filter(Boolean);
      if (code && oBatches.includes(code)) score += 50;
      if (lineBatch.some((b) => oBatches.includes(b))) score += 50;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }

    if (bestIdx < 0 || bestScore < 35) return line;
    usedOcr.add(bestIdx);
    return mergeLotOntoLine(line, ocrLines[bestIdx], asOf);
  });

  // Append OCR-only product lines that were not associated (continued pages with missing SL).
  for (let i = 0; i < ocrLines.length; i++) {
    if (usedOcr.has(i)) continue;
    const o = ocrLines[i];
    if (!(o.proposedLots ?? []).some((p) => detectedLotSignals(p).detected)) continue;
    // Skip if description already present.
    const dup = out.some((l) => descMatchScore(l.description || '', o.description || '') >= 80);
    if (dup) continue;
    out.push({
      ...o,
      proposedLots: (o.proposedLots ?? []).map((p) =>
        annotateProposedLot(materializeProposedLotDates(p, true), asOf),
      ),
    });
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
  const pages = await rasterizePdfPages(pdfBuffer, {
    maxPages: opts?.maxPages ?? 40,
    scale: opts?.scale ?? 3.2,
  });
  const pageTexts: string[] = [];
  let meanSum = 0;
  let meanN = 0;
  for (const page of pages) {
    const ocr = await recognizeImageBestEffort(page.png, 'image/png');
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
        return {
          ...ol,
          proposedLots:
            loted.lines.find(
              (x) => x === ol || descMatchScore(x.description || '', ol.description || '') >= 70,
            )?.proposedLots ?? ol.proposedLots,
        };
      }
      return mergeLotOntoLine(
        {
          ...ol,
          unitPrice: emb.unitPrice ?? ol.unitPrice,
          lineTotal: emb.lineTotal ?? ol.lineTotal,
          quantity: emb.quantity ?? ol.quantity,
          uom: emb.uom ?? ol.uom,
          supplierProductCode: emb.supplierProductCode ?? ol.supplierProductCode,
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
  return merged;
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

  for (const page of pages) {
    const ocr = await recognizeImageBestEffort(page.png, 'image/png');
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
