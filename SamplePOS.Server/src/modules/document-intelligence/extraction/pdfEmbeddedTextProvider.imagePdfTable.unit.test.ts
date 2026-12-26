/**
 * Image-only PDF: the per-page geometry table pass supplies the lines (with their page regions),
 * the header comes from page 1, a later page naming another document number is flagged, an unread
 * total is reported, and text-matching lot enrichment does not run over geometry-read lots. With no
 * table found, the page-text path runs as before.
 */
import { describe, expect, it, jest, beforeEach } from '@jest/globals';

type Line = Record<string, unknown> & { sourceLineNumber: number; lineTotal: number | null };

const extractImagePdfTable = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const enrichPdfLinesWithPageOcr = jest.fn(async (args: { lines: Line[] }) => ({ lines: args.lines, warnings: [], status: 'COMPLETE', ocrPageCount: 1 }));
const ocrEntirePdfToText = jest.fn(async () => ({ text: '', warnings: [], pageCount: 2, layoutLines: null, meanConfidence: null }));

jest.unstable_mockModule('./ocr/table/pdfPhotoTable.js', () => ({ extractImagePdfTable, PDF_TABLE_RENDER_SCALE: 2 }));
jest.unstable_mockModule('./hybridPdfLotEnrichment.js', () => ({
  enrichPdfLinesWithPageOcr,
  ocrEntirePdfToText,
  buildLotEnrichmentMeta: (status: string, ocrPageCount?: number) => ({ revision: 1, status, at: '2026-12-24T00:00:00.000Z', ocrPageCount }),
}));

const { pdfEmbeddedTextProvider } = await import('./pdfEmbeddedTextProvider.js');

const region = { x: 10, y: 20, width: 30, height: 12 };
function line(n: number, page: number, description: string, qty: number, rate: number): Line {
  return {
    sourceLineNumber: n,
    description,
    quantity: qty,
    unitPrice: rate,
    lineTotal: qty * rate,
    uom: 'PA',
    raw: { photoTable: { page, status: 'confirmed' } },
    provenance: ['description', 'quantity', 'unitPrice', 'lineTotal'].map((f) => ({
      providerId: 'pdf-embedded-text',
      providerVersion: 'x',
      extractedAt: '2026-12-24T00:00:00.000Z',
      pageNumber: page,
      fieldPath: `lines.${n - 1}.${f}`,
      region,
      validationStatus: 'EXTRACTED',
      fieldConfidence: 0.9,
    })),
  };
}

const imageOnlyPdf = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n');
const input = { buffer: imageOnlyPdf, kind: 'pdf', detectedMimeType: 'application/pdf', originalFilename: 'scan.pdf' } as never;

beforeEach(() => {
  extractImagePdfTable.mockReset();
  enrichPdfLinesWithPageOcr.mockClear();
  ocrEntirePdfToText.mockClear();
});

describe('pdfEmbeddedTextProvider — image-only PDF table pass', () => {
  it('uses the per-page table lines with their page regions and does not re-associate lots by text', async () => {
    extractImagePdfTable.mockResolvedValue({
      pages: [
        { page: 1, headerText: 'TAX INVOICE\nInvoice No.: 4410\nDated: 14-Dec-26', pageText: '', lineCount: 2, outcome: { ok: true } },
        { page: 2, headerText: 'TAX INVOICE\nInvoice No.: 4411', pageText: '', lineCount: 1, outcome: { ok: true } },
      ],
      lines: [line(1, 1, 'Flagyl 400mg Tab 1x20', 1, 40000), line(2, 1, 'Benylin Flu Syrup 200ml', 3, 32000), line(3, 2, 'Panadol Extra Tab 10x10', 3, 23000)],
      warnings: ['Page 1: Photo table: 2 line(s) read, 2 confirmed by qty × rate = amount, 0 need review.'],
      total: null,
      totalMatchesLines: false,
      pagesWithLines: [1, 2],
    });
    const ex = await pdfEmbeddedTextProvider.extract(input);

    expect(extractImagePdfTable).toHaveBeenCalledTimes(1);
    expect(ocrEntirePdfToText).not.toHaveBeenCalled();
    expect(enrichPdfLinesWithPageOcr).not.toHaveBeenCalled();
    expect(ex.lotEnrichment?.status).toBe('SKIPPED_COMPLETE');
    expect(ex.pageCount).toBe(2);
    expect(ex.lines.map((l) => l.sourceLineNumber)).toEqual([1, 2, 3]);
    expect(ex.lines[2]!.provenance?.find((p) => p.fieldPath === 'lines.2.lineTotal')).toMatchObject({ pageNumber: 2, region });
    expect(ex.header.externalDocumentNumber).toBe('4410');
    expect(ex.header.total).toBeNull();
    expect(ex.warnings.join('\n')).toContain('Page 2 shows document number 4411; page 1 shows 4410. Check that the pages belong to one invoice.');
    expect(ex.warnings.join('\n')).toContain('Printed invoice total not read. The line amounts add up to 205000; confirm the total against the document.');
  });

  it('falls back to the page-text path when no page yields a table', async () => {
    extractImagePdfTable.mockResolvedValue({ pages: [{ page: 1, headerText: '', pageText: '', lineCount: 0, outcome: { ok: true } }], lines: [], warnings: [], total: null, totalMatchesLines: false, pagesWithLines: [] });
    const ex = await pdfEmbeddedTextProvider.extract(input);
    expect(ocrEntirePdfToText).toHaveBeenCalledTimes(1);
    expect(ex.warnings.join('\n')).toContain('Image-only PDF: no line-item table found by the page table pass; lines come from page text.');
  });

  it('keeps a priced table when OCR missed the word invoice, but still treats a label as a label', async () => {
    const result = (lines: Line[], pageText: string) => ({
      pages: [{ page: 1, headerText: '', pageText, lineCount: lines.length, outcome: { ok: true } }],
      lines,
      warnings: [],
      total: null,
      totalMatchesLines: false,
      pagesWithLines: [1],
    });
    const text = 'Flagyl 400mg\nBatch: Ae835\nExpiry: 31-Jul-28\nBenylin 200ml\nBatch: 348853\nExpiry: 31-Jan-29';
    const priced = [line(1, 1, 'Flagyl 400mg', 1, 40000), line(2, 1, 'Benylin 200ml', 3, 32000)];
    extractImagePdfTable.mockResolvedValue(result(priced, text));
    const kept = await pdfEmbeddedTextProvider.extract(input);
    expect(kept.lines.map((l) => [l.description, l.quantity, l.unitPrice, l.lineTotal])).toEqual([
      ['Flagyl 400mg', 1, 40000, 40000],
      ['Benylin 200ml', 3, 32000, 96000],
    ]);
    expect(ocrEntirePdfToText).not.toHaveBeenCalled();

    await pdfEmbeddedTextProvider.extract({ ...(input as object), originalFilename: 'carton-label.pdf' } as never);
    expect(ocrEntirePdfToText).toHaveBeenCalledTimes(1);

    ocrEntirePdfToText.mockClear();
    const unpriced = priced.map((l) => ({ ...l, quantity: null, unitPrice: null, lineTotal: null, raw: { photoTable: { page: 1, status: 'review' } } })) as unknown as Line[];
    extractImagePdfTable.mockResolvedValue(result(unpriced, text));
    await pdfEmbeddedTextProvider.extract(input);
    expect(ocrEntirePdfToText).toHaveBeenCalledTimes(1);
  });

  it('reports why the table pass failed instead of saying no table was found', async () => {
    extractImagePdfTable.mockResolvedValue({
      pages: [{ page: 1, headerText: '', pageText: '', lineCount: 0, outcome: { ok: false, reason: 'photo table extraction timed out after 600s' } }],
      lines: [],
      warnings: [],
      total: null,
      totalMatchesLines: false,
      pagesWithLines: [],
    });
    const ex = await pdfEmbeddedTextProvider.extract(input);
    expect(ex.warnings.join('\n')).toContain('page 1: photo table extraction timed out after 600s');
    expect(ex.warnings.join('\n')).not.toContain('no line-item table found');
  });

  it('keeps document-level total and page warnings when many lines need review', async () => {
    const lines = [line(1, 1, 'Flagyl 400mg', 1, 40000), line(2, 1, 'Benylin 200ml', 3, 32000)];
    extractImagePdfTable.mockResolvedValue({
      pages: [
        { page: 1, headerText: 'TAX INVOICE\nInvoice No.: 4410', pageText: '', lineCount: 2, outcome: { ok: true } },
        { page: 2, headerText: '', pageText: '', lineCount: 0, outcome: { ok: false, reason: 'timed out' } },
      ],
      lines,
      warnings: [...Array.from({ length: 20 }, (_, i) => `Page 1: Line ${i + 1} (item): needs review`), 'Page 2: table pass skipped (timed out).'],
      total: null,
      totalMatchesLines: false,
      pagesWithLines: [1],
    });
    const ex = await pdfEmbeddedTextProvider.extract(input);
    expect(ex.header.total).toBeNull();
    expect(ex.warnings).toContain('Printed invoice total not read. The line amounts add up to 136000; confirm the total against the document.');
    expect(ex.warnings).toContain('No line items read on page(s) 2. Check those pages for items.');
    expect(ex.warnings).toContain('Page 2: table pass skipped (timed out).');
  });

  it('never runs the table pass on a PDF with embedded text', async () => {
    extractImagePdfTable.mockResolvedValue({ pages: [], lines: [], warnings: [], total: null, totalMatchesLines: false, pagesWithLines: [] });
    const textPdf = Buffer.from(
      '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 300]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n4 0 obj<</Length 60>>stream\nBT /F1 12 Tf 20 200 Td (Invoice No: 77 Total 5,000.00) Tj ET\nendstream endobj\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n',
    );
    await pdfEmbeddedTextProvider.extract({ buffer: textPdf, kind: 'pdf', detectedMimeType: 'application/pdf', originalFilename: 't.pdf' } as never);
    expect(extractImagePdfTable).not.toHaveBeenCalled();
  });
});
