import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { pdfEmbeddedTextProvider } from './pdfEmbeddedTextProvider.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, '__fixtures__', 'pharmacure-tally-invoice.pdf');

describe('pdfEmbeddedTextProvider — Tally invoice PDF', () => {
  it('extracts header + line items from Pharmacure sample invoice', async () => {
    const buffer = readFileSync(fixture);
    const result = await pdfEmbeddedTextProvider.extract({
      buffer,
      detectedMimeType: 'application/pdf',
      originalFilename: 'pharmacure-tally-invoice.pdf',
      kind: 'pdf',
    });

    expect(result.header.documentTypeHint).toBe('SUPPLIER_TAX_INVOICE');
    expect(result.header.externalDocumentNumber).toBe('PP/SAL/014/26');
    expect(result.header.supplierName).toMatch(/PHARMACURE/i);
    expect(result.header.documentDate).toBe('2026-12-04');
    expect(result.header.currency).toBe('UGX');
    expect(result.header.total).toBe(354000);
    expect(result.header.deliveryReference).toBe('PP/DEL/015/26');
    expect(result.lines.length).toBeGreaterThanOrEqual(5);
    expect(result.lines.map((l) => l.description)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/Gutta Percha 15-40/i),
        expect.stringMatching(/Ruby Flow A3/i),
      ]),
    );
  }, 120_000);
});
