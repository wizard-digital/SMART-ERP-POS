/**
 * Image-only PDF (a scan or a phone photo saved as PDF) → line items, page by page, through the same
 * geometry-aware table pass as a photo. Each page is read on its own: pages of one invoice need not
 * share geometry. Lines keep their page and continue the numbering of the page before.
 */
import { rasterizePdfPages } from '../../pdfPageRaster.js';
import { checkExtractionCancelled } from '../../extractionContext.js';
import type { DocIntelligenceExtractedLine } from '../../../../../../../shared/domain/documentIntelligenceSsot.js';
import { photoTableToExtraction } from './photoTableLines.js';
import { runPhotoTable } from './photoTableRunner.js';
import type { PhotoTableOutcome } from './photoTable.js';

/**
 * Render scale for PDF pages. Region coordinates are on this render; the page image served for the
 * review screen must use the same scale. Higher scales add no detail to a scanned page.
 */
export const PDF_TABLE_RENDER_SCALE = 2;

export type PdfTablePage = {
  page: number;
  outcome: PhotoTableOutcome;
  headerText: string;
  pageText: string;
  lineCount: number;
};

export type PdfTableResult = {
  pages: PdfTablePage[];
  lines: DocIntelligenceExtractedLine[];
  warnings: string[];
  /** Printed total from the last page that shows one. */
  total: number | null;
  totalMatchesLines: boolean;
  /** Pages, in order, whose table pass produced line items. */
  pagesWithLines: number[];
};

export async function extractImagePdfTable(
  pdf: Buffer,
  ctx: { providerId: string; providerVersion: string; extractedAt: string; maxPages?: number },
  run: (png: Buffer) => Promise<PhotoTableOutcome> = runPhotoTable,
): Promise<PdfTableResult> {
  const rasters = await rasterizePdfPages(pdf, { scale: PDF_TABLE_RENDER_SCALE, maxPages: ctx.maxPages ?? 40 });
  const pages: PdfTablePage[] = [];
  const lines: DocIntelligenceExtractedLine[] = [];
  const warnings: string[] = [];
  let total: number | null = null;
  for (const r of rasters) {
    await checkExtractionCancelled();
    const outcome = await run(r.png);
    const headerText = outcome.ok ? (outcome.table?.headerText ?? '') : '';
    const pageText = outcome.ok ? (outcome.table?.pageText ?? '') : '';
    if (!outcome.ok) {
      warnings.push(`Page ${r.pageNumber}: table pass skipped (${outcome.reason}).`);
      pages.push({ page: r.pageNumber, outcome, headerText, pageText, lineCount: 0 });
      continue;
    }
    const t = photoTableToExtraction(outcome, { ...ctx, page: r.pageNumber, lineOffset: lines.length });
    lines.push(...t.lines);
    warnings.push(...t.warnings.map((w) => `Page ${r.pageNumber}: ${w}`));
    if (t.total != null) total = t.total;
    pages.push({ page: r.pageNumber, outcome, headerText, pageText, lineCount: t.lines.length });
  }
  const sum = Math.round(lines.reduce((s, l) => s + (l.lineTotal ?? 0), 0) * 100) / 100;
  const totalMatchesLines = total != null && Math.abs(sum - total) < 0.01;
  // One printed total covers every page: a page's own sum against it, or a page without it, says nothing.
  const shown =
    rasters.length > 1
      ? warnings
          .filter((w) => !/: No totals line found under the table|: Line amounts add up to [\d.]+, the printed total is /.test(w))
          .map((w) => w.replace(/ Line amounts (?:do not )?match the printed total [\d.]+\.$/, ''))
      : warnings;
  if (rasters.length > 1 && totalMatchesLines) shown.push(`All ${rasters.length} pages: line amounts add up to the printed total ${total}.`);
  return { pages, lines, warnings: shown, total, totalMatchesLines, pagesWithLines: pages.filter((p) => p.lineCount > 0).map((p) => p.page) };
}
