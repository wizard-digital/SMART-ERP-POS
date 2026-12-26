/**
 * Image-based PDF recognition — uses page OCR (DOCINT_PAGE_OCR=1).
 * Fixture: PROOF_GATES_ARTIFACTS/docint-whatsapp/image to PDF.pdf
 */
process.env.DOCINT_PAGE_OCR = '1';

import { describe, expect, it } from '@jest/globals';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
import { pdfEmbeddedTextProvider } from './pdfEmbeddedTextProvider.js';
import { parseEmbeddedPdfFields } from './pdfEmbeddedTextParsers.js';
import { extractPhotoInvoiceLines } from './photoInvoiceParsers.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = resolve(here, '../../../../../PROOF_GATES_ARTIFACTS/docint-whatsapp/image to PDF.pdf');
const altFixture = resolve(here, '../../../../../PROOF_GATES_ARTIFACTS/docint-whatsapp/image_to_PDF.pdf');
const outJson = resolve(here, '../../../../../PROOF_GATES_ARTIFACTS/docint-whatsapp/extract-live.json');

describe('image-based PDF — photo invoice recognition', () => {
  it('parser recovers Flagyl/Melmet/Benylin from known OCR layout of this invoice', () => {
    // Prove the layout contract with clean OCR of the same document structure.
    const clean = `
INVOICE
Invoice No. 4410
Dated 14-Dec-26
1 Uk - Flagyl 400mg Tab 1x200 1 PA 40,000.00 40,000.00
Batch: Ae835
Expiry: 31-Jul-28
2 Melmet-Metformin Hydro 1000 MG SR(1x30) 1 PA 13,500.00 13,500.00
Batch: METYO152
Expiry: 30-Aug-28
continued ...
-- 2 of 2 --
INVOICE(Page 2)
3 Benylin 4 Flu Syrup 200ml 3 BC 32,000.00 96,000.00
Batch: 348853
Expiry: 31-Jan-29
Total 354,000.00
`;
    const fields = parseEmbeddedPdfFields(clean, 'image to PDF.pdf');
    expect(fields.documentTypeHint).toBe('SUPPLIER_TAX_INVOICE');
    expect(fields.externalDocumentNumber).toBe('4410');
    expect(fields.documentDate).toBe('2026-12-14');
    expect(fields.lines.length).toBeGreaterThanOrEqual(3);
    expect(extractPhotoInvoiceLines(clean).some((l) => /flagyl/i.test(l.description || ''))).toBe(
      true,
    );
  });

  const livePath = existsSync(fixture) ? fixture : altFixture;
  // Missing fixture is reported as skipped, never as a pass.
  (existsSync(livePath) ? it : it.skip)(
    'live extract of image to PDF.pdf runs page OCR (does not refuse image-only PDF)',
    async () => {
      const path = livePath;
      const buffer = readFileSync(path);
      const result = await pdfEmbeddedTextProvider.extract({
        buffer,
        detectedMimeType: 'application/pdf',
        originalFilename: 'image to PDF.pdf',
        kind: 'pdf',
      });
      expect(result.pageCount).toBe(2);
      expect(result.warnings.some((w) => /page/i.test(w) && /product line/i.test(w))).toBe(true);
      expect(result.warnings.some((w) => /No embedded text on .* enable local OCR/i.test(w))).toBe(
        false,
      );
      // The production path must use the table pass: 42 products, 23 on page 1 and 19 on page 2.
      expect(result.warnings.join('\n')).not.toMatch(/lines come from page text/);
      expect(result.lines).toHaveLength(42);
      expect(result.lines.map((l) => l.sourceLineNumber)).toEqual(Array.from({ length: 42 }, (_, i) => i + 1));
      expect(result.lines.map((l) => (l.raw as { photoTable?: { page?: number } } | undefined)?.photoTable?.page)).toEqual([
        ...Array(23).fill(1),
        ...Array(19).fill(2),
      ]);
      expect(
        result.lines.filter((l) => /\b(?:batch|baich|expiry)\s*[:;.]/i.test(l.description ?? '')).map((l) => l.description),
      ).toEqual([]);
      expect(result.warnings.some((w) => w.startsWith('Printed invoice total not read.')) || result.header.total === 1136800).toBe(true);
      expect(result.header.documentTypeHint).toBe('SUPPLIER_TAX_INVOICE');
      // Duplicate low-confidence spam must be aggregated away.
      const lowConfHits = result.warnings.filter((w) =>
        /Photograph looks low-confidence/i.test(w),
      ).length;
      expect(lowConfHits).toBeLessThanOrEqual(1);
      const withLots = result.lines.filter((l) =>
        (l.proposedLots ?? []).some((p) => p.batchNumber || p.expiryDate || p.originalExpiryText),
      ).length;
      writeFileSync(
        outJson,
        JSON.stringify(
          {
            pageCount: result.pageCount,
            lineCount: result.lines.length,
            type: result.header.documentTypeHint,
            docNo: result.header.externalDocumentNumber,
            date: result.header.documentDate,
            total: result.header.total,
            withLots,
            warningCount: result.warnings.length,
            warnings: result.warnings,
            lines: result.lines.slice(0, 20).map((l) => ({
              n: l.sourceLineNumber,
              d: l.description,
              q: l.quantity,
              u: l.uom,
              p: l.unitPrice,
              t: l.lineTotal,
              batch: l.proposedLots?.[0]?.batchNumber,
              exp: l.proposedLots?.[0]?.expiryDate || l.proposedLots?.[0]?.originalExpiryText,
              lotStatus: l.proposedLots?.[0]?.reviewStatus,
              conf: l.raw?.fieldConfidence,
            })),
          },
          null,
          2,
        ),
      );
      expect(result.pageCount).toBeGreaterThanOrEqual(2);
      // Commercial fields should track the document (names may be OCR-noisy but recognisable).
      const nameHits = result.lines.filter((l) =>
        /haldol|panadol|cefix|metronidaz|mucolyn|condom|salbutamol|azicin|flagyl|benylin|xykaa|bisacodyl/i.test(
          l.description || '',
        ),
      ).length;
      expect(nameHits + withLots).toBeGreaterThanOrEqual(2);
      const reconciled = result.lines.filter((l) => {
        if (l.quantity == null || l.unitPrice == null || l.lineTotal == null) return false;
        return Math.abs(l.quantity * l.unitPrice - l.lineTotal) <= Math.max(1, l.lineTotal * 0.02);
      }).length;
      expect(reconciled).toBeGreaterThanOrEqual(2);
    },
    600_000,
  );
});
