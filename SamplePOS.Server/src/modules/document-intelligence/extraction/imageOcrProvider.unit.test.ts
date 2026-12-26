import { describe, expect, it, jest, beforeEach } from '@jest/globals';
import type { PhotoTableOutcome } from './ocr/table/photoTable.js';

const recognize = jest.fn(async () => ({
  text: `PHARMACURE COMPANY LIMITED
SUPPLIER TAX INVOICE
Invoice No: SBILL-IMG-001
Date: 13/12/2026
Mounjaro 5mg inj  1  EA  1,250,000
Total: UGX 1,250,000`,
  warnings: ['OCR engine: tesseract.js (image/jpeg)'],
  meanConfidence: 72,
  orientationDegrees: null,
}));
jest.unstable_mockModule('./ocr/localOcr.js', () => ({
  localOcr: { id: 'local-ocr', sendsDataExternally: false, isAvailable: async () => true, recognize },
}));

let photoOutcome: PhotoTableOutcome = { ok: false, version: 'photo-table-1', reason: 'test: no table', ms: 0 };
const runPhotoTable = jest.fn(async () => photoOutcome);
jest.unstable_mockModule('./ocr/table/photoTableRunner.js', () => ({ runPhotoTable, shutdownPhotoTableWorker: () => undefined }));

const { imageOcrProvider } = await import('./imageOcrProvider.js');

const poly = (x: number, y: number) => [
  { x, y },
  { x: x + 10, y },
  { x: x + 10, y: y + 5 },
  { x, y: y + 5 },
];
const cell = (value: number | null, basis: 'read' | 'derived' | 'unreadable', y: number, marks: string[] = []) => ({
  value,
  basis,
  reads: value != null && basis === 'read' ? [{ value, text: `${value}.00`, confidence: 91, source: 'cell-enhanced' }] : [],
  box: { x0: 0, y0: y, x1: 10, y1: y + 5 },
  originalPolygon: poly(100, y),
  marks,
});

const strokePath = Array.from({ length: 200 }, (_, i) => ({ x: i, y: 20 }));

function tableOutcome(quality: string[] = [], headerText = 'PHARMACURE COMPANY LIMITED\nInvoice No: SBILL-IMG-002\nDate: 14/12/2026'): PhotoTableOutcome {
  return {
    ok: true,
    version: 'photo-table-3',
    geometry: {
      rotationDegrees: 270,
      skewDegrees: -1.78,
      scale: 3.33,
      steps: [],
      width: 3400,
      height: 1913,
      quality: { sharpness: 654, contrast: 84, problems: quality },
    },
    original: { width: 574, height: 1020 },
    ms: 1,
    table: {
      engine: 'tesseract.js-5',
      engineVersion: '5.1.1',
      warnings: [],
      timingsMs: {},
      columns: [],
      layout: { textHeight: 35, rowPitch: 46 },
      headerText,
      pageText: 'Salbutamol 10x10 2 1000 2000\nDexamethasone 10x10 1900 9500\nTotal 11500',
      stages: { cellCrops: 6, secondReadRows: 1, suppressedVariantBuilt: true },
      marks: [
        {
          id: 'm1',
          kind: 'handwritten-stroke',
          box: { x0: 0, y0: 18, x1: 200, y1: 22 },
          path: strokePath,
          length: 200,
          angleDeg: 0,
          wobble: 0.4,
          textCrossing: 0.9,
          why: 'crosses printed text (90% of its length)',
          originalPath: strokePath,
          originalPolygon: poly(90, 18),
        },
      ],
      total: { printed: 11500, sumOfLines: 11500, matches: true, reads: [] },
      lines: [
        {
          index: 1,
          description: { text: 'Salbutamol 10x10', candidates: [{ text: 'Salbutamol 10x10', confidence: 92, source: 'cell' }], marks: [], box: { x0: 0, y0: 0, x1: 1, y1: 1 }, originalPolygon: poly(10, 10) },
          qty: cell(2, 'read', 10),
          rate: cell(1000, 'read', 10),
          amount: cell(2000, 'read', 10),
          status: 'confirmed',
          confidence: 0.9,
          reasons: [],
          notes: [],
        },
        {
          index: 2,
          description: { text: 'Dexamethasone 10x10', candidates: [{ text: 'Dexamethasone 10x10', confidence: 80, source: 'cell' }], marks: [], box: { x0: 0, y0: 0, x1: 1, y1: 1 }, originalPolygon: poly(10, 20) },
          qty: cell(5, 'derived', 20, ['m1']),
          rate: cell(1900, 'read', 20),
          amount: cell(9500, 'read', 20),
          status: 'review',
          confidence: 0.5,
          reasons: ['qty unreadable under a handwritten stroke; 5 computed from the other two'],
          notes: ['handwritten stroke across the line; not treated as a deletion'],
        },
      ],
    },
  };
}

describe('imageOcrProvider', () => {
  beforeEach(() => {
    photoOutcome = { ok: false, version: 'photo-table-1', reason: 'test: no table', ms: 0 };
    runPhotoTable.mockClear();
    recognize.mockClear();
  });

  it('supports jpeg/png/tiff', () => {
    expect(imageOcrProvider.supports({ kind: 'jpeg', buffer: Buffer.alloc(0), detectedMimeType: 'image/jpeg', originalFilename: 'a.jpg' })).toBe(true);
    expect(imageOcrProvider.supports({ kind: 'pdf', buffer: Buffer.alloc(0), detectedMimeType: 'application/pdf', originalFilename: 'a.pdf' })).toBe(false);
  });

  it('extracts header and lines from OCR text when the table pass finds nothing', async () => {
    const result = await imageOcrProvider.extract({
      kind: 'jpeg',
      buffer: Buffer.from([0xff, 0xd8, 0xff]),
      detectedMimeType: 'image/jpeg',
      originalFilename: 'invoice.jpg',
    });
    expect(recognize).toHaveBeenCalled();
    expect(result.providerId).toBe('image-ocr');
    expect(result.header.rawTextPreview).toMatch(/PHARMACURE/i);
    expect(result.warnings.some((w) => /OCR engine:/i.test(w))).toBe(true);
    expect(result.warnings).toContain('Photo table pass skipped: test: no table');
    expect(result.lines.every((l) => !(l.raw as Record<string, unknown> | undefined)?.photoTable)).toBe(true);
  });

  it('uses the photo table lines with per-cell evidence on the original photo, review rows flagged', async () => {
    photoOutcome = tableOutcome();
    const result = await imageOcrProvider.extract({
      kind: 'jpeg',
      buffer: Buffer.from([0xff, 0xd8, 0xff]),
      detectedMimeType: 'image/jpeg',
      originalFilename: 'bill.jpg',
    });
    expect(runPhotoTable).toHaveBeenCalledTimes(1);
    // Staged: the whole-page legacy OCR does not run when the table pass succeeded.
    expect(recognize).not.toHaveBeenCalled();
    expect(result.lines.map((l) => [l.sourceLineNumber, l.description, l.quantity, l.unitPrice, l.lineTotal])).toEqual([
      [1, 'Salbutamol 10x10', 2, 1000, 2000],
      [2, 'Dexamethasone 10x10', 5, 1900, 9500],
    ]);
    const qtyProv = (i: number) => result.lines[i]!.provenance!.find((p) => p.fieldPath === `lines.${i}.quantity`)!;
    expect(qtyProv(0)).toMatchObject({ validationStatus: 'EXTRACTED', pageNumber: 1, region: { x: 100, y: 10, width: 10, height: 5 } });
    expect(qtyProv(1).validationStatus).toBe('WARNED');

    type Ev = { value: number | null; basis: string; originalText: string | null; normalizedText: string | null; confidence: number | null; processedBox: unknown; polygon: unknown[]; marks: string[]; reads: unknown[] };
    type Photo = { status: string; page: number; engine: string; engineVersion: string; version: string; notes: string[]; quantity: Ev; unitPrice: Ev; marks: Array<{ id: string; kind: string; path: unknown[]; polygon: unknown[] }> };
    const read = (result.lines[0]!.raw as { photoTable: Photo }).photoTable;
    expect(read).toMatchObject({ page: 1, photo: { width: 574, height: 1020 }, engine: 'tesseract.js-5', engineVersion: '5.1.1', version: 'photo-table-3', status: 'confirmed', marks: [] });
    expect(read.quantity).toMatchObject({ value: 2, basis: 'read', originalText: '2.00', normalizedText: '2', confidence: 91, processedBox: { x0: 0, y0: 10, x1: 10, y1: 15 }, marks: [] });
    expect(read.quantity.polygon).toHaveLength(4);

    const review = (result.lines[1]!.raw as { photoTable: Photo }).photoTable;
    expect(review.status).toBe('review');
    // Computed, not read: no source text or engine confidence is claimed for it.
    expect(review.quantity).toMatchObject({ value: 5, basis: 'derived', originalText: null, normalizedText: '5', confidence: null, reads: [], marks: ['m1'] });
    expect(review.notes).toEqual(['handwritten stroke across the line; not treated as a deletion']);
    expect(review.marks).toHaveLength(1);
    expect(review.marks[0]).toMatchObject({ id: 'm1', kind: 'handwritten-stroke' });
    expect(review.marks[0]!.path.length).toBeLessThanOrEqual(16);

    expect(result.warnings.some((w) => w.startsWith('Line 2 (Dexamethasone 10x10): qty unreadable under a handwritten stroke'))).toBe(true);
    expect(result.warnings[0]).toMatch(/2 line\(s\) read, 1 confirmed .* 1 need review\. Line amounts match the printed total 11500/);
    expect(result.warnings.some((w) => /Unreadable image/i.test(w))).toBe(false);
    // Header fields come from the text above the table; the reconciled printed total outranks page text.
    expect(result.header.supplierName).toMatch(/PHARMACURE/);
    expect(result.header.externalDocumentNumber).toBe('SBILL-IMG-002');
    expect(result.header.total).toBe(11500);
  });

  it('header date from a till-bill "Date" line; never "Due Date"; an either-way day/month is not guessed', async () => {
    const run = async (headerText: string) => {
      photoOutcome = tableOutcome([], headerText);
      return imageOcrProvider.extract({ kind: 'jpeg', buffer: Buffer.from([0xff, 0xd8, 0xff]), detectedMimeType: 'image/jpeg', originalFilename: 'bill.jpg' });
    };
    // OCR text of the Biogen 5851 header crop.
    const biogen = await run('BIOGEN PHARMA LTD\nBill No. © 58851 Time © 15:47 hrs t ¢ 5 &\nDate 21-12-2026 = =U oe BC $3K oF\nSI Description Qty —= Rate Amount');
    expect(biogen.header.documentDate).toBe('2026-12-21');
    expect(biogen.header.supplierName).toBe('BIOGEN PHARMA LTD');
    expect((await run('ACME LTD\nDue Date 01-02-2027')).header.documentDate).toBeNull();
    const ambiguous = await run('ACME LTD\nDate 03/04/2026');
    expect(ambiguous.header.documentDate).toBeNull();
    expect(ambiguous.warnings).toContain('Document date "03/04/2026" is ambiguous (day/month). Enter the date in review.');
  });

  it('a till bill with a reconstructed priced table is typed as a supplier invoice; a titled header keeps its own type', async () => {
    const run = async (headerText: string) => {
      photoOutcome = tableOutcome([], headerText);
      return imageOcrProvider.extract({ kind: 'jpeg', buffer: Buffer.from([0xff, 0xd8, 0xff]), detectedMimeType: 'image/jpeg', originalFilename: 'biogen-5851-whatsapp.jpeg' });
    };
    const biogen = await run('BIOGEN PHARMA LTD\nBill No. © 58851 Time © 15:47 hrs t ¢ 5 &\nDate 21-12-2026 = =U oe BC $3K oF\nSI Description Qty —= Rate Amount');
    expect(biogen.header.documentTypeHint).toBe('SUPPLIER_TAX_INVOICE');
    expect(biogen.warnings.filter((w) => w.startsWith('Identified as '))).toEqual([
      expect.stringMatching(/^Identified as SUPPLIER_TAX_INVOICE \(\d+%\): .*body: bill number label.*priced line items/),
    ]);
    const credit = await run('ACME LTD\nCREDIT NOTE\nCredit Note No. CN-9');
    expect(credit.header.documentTypeHint).toBe('SUPPLIER_CREDIT_NOTE');
    expect(credit.warnings.some((w) => w.startsWith('Identified as '))).toBe(false);
  });

  it('screen photo of an app supplier invoice: supplier from the merged two-column header, no garbled due date, no page-text line-sum warning', async () => {
    // OCR text of the SBILL-2026-1908 screen-photo header crop (summary panel included).
    photoOutcome = tableOutcome(
      [],
      '- + = 1 | of1 | fo)\nENBER PHARMACY SUPPLIER INVOICE\nL SBILL-2026-1908\ngrey Pain : ; : RMACURE COMPANY LIMITE\n' +
        'SUPPLIER Status PARTIALLY PAID\nPHARMACURE COMPANY LIMITED Supplier Rel INV-GR-2026-1926\nContact: DR. Henry Irwoice Dae 12/8/2026\n' +
        '+256752283039\nDue Date 11712027\nTotal UGX 1,429,000.00\nPad UGX 1,250,000.00\nBalance UGX 179,000.00\nLINE ITEMS',
    );
    const result = await imageOcrProvider.extract({ kind: 'jpeg', buffer: Buffer.from([0xff, 0xd8, 0xff]), detectedMimeType: 'image/jpeg', originalFilename: 'WhatsApp Image.jpeg' });
    expect(result.header.supplierName).toBe('PHARMACURE COMPANY LIMITED');
    expect(result.header.externalDocumentNumber).toBe('SBILL-2026-1908');
    expect(result.header.dueDate).toBeNull();
    expect(result.header.documentDate).toBeNull();
    expect(result.header.currency).toBe('UGX');
    // The table's reconciled total stands; nothing contradicts it.
    expect(result.header.total).toBe(11500);
    expect(result.warnings.filter((w) => /^Line totals \(/.test(w))).toEqual([]);
    expect(result.warnings[0]).toMatch(/Line amounts match the printed total 11500/);
  });

  it('keeps a priced table with batch and expiry when the invoice heading was not read', async () => {
    const header = 'Salbutamol 10x10\nBatch: AB123\nExpiry: 31-Jul-28';
    const outcome = tableOutcome([], header);
    if (!outcome.ok || !outcome.table) throw new Error('fixture');
    outcome.table.lines[1]!.status = 'confirmed';
    photoOutcome = outcome;
    const input = { kind: 'jpeg', buffer: Buffer.from([0xff, 0xd8, 0xff]), detectedMimeType: 'image/jpeg', originalFilename: 'scan.jpg' } as const;
    const kept = await imageOcrProvider.extract(input);
    expect(recognize).not.toHaveBeenCalled();
    expect(kept.lines.map((l) => [l.description, l.lineTotal])).toEqual([
      ['Salbutamol 10x10', 2000],
      ['Dexamethasone 10x10', 9500],
    ]);
    expect(kept.header.documentTypeHint).not.toBe('PRODUCT_LABEL');

    const label = await imageOcrProvider.extract({ ...input, originalFilename: 'product-label.jpg' });
    expect(recognize).toHaveBeenCalled();
    expect(label.lines.every((l) => !(l.raw as Record<string, unknown> | undefined)?.photoTable)).toBe(true);
  });

  it('warns about photo quality problems', async () => {
    photoOutcome = tableOutcome(['blurred (sharpness 20)']);
    const result = await imageOcrProvider.extract({ kind: 'jpeg', buffer: Buffer.from([0xff, 0xd8, 0xff]), detectedMimeType: 'image/jpeg', originalFilename: 'bill.jpg' });
    expect(result.warnings.some((w) => w.startsWith('Photo quality: blurred (sharpness 20)'))).toBe(true);
  });

  it('never runs the table pass on TIFF (not decodable by the raster library)', async () => {
    await imageOcrProvider.extract({ kind: 'tiff', buffer: Buffer.from([0x49, 0x49, 0x2a, 0x00]), detectedMimeType: 'image/tiff', originalFilename: 'a.tif' });
    expect(runPhotoTable).not.toHaveBeenCalled();
    expect(recognize).toHaveBeenCalled();
  });
});
