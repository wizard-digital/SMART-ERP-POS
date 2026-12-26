import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { pdfEmbeddedTextProvider } from './pdfEmbeddedTextProvider.js';
import { salvagePdfText } from './salvagePdfText.js';
import { parseEmbeddedPdfFields } from './pdfEmbeddedTextParsers.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, '__fixtures__', 'native-erp-supplier-invoice-sbill.pdf');

describe('pdfEmbeddedTextProvider — native ERP supplier invoice PDF', () => {
  it('salvaged stream text parses five line items', () => {
    const buffer = readFileSync(fixture);
    const { text } = salvagePdfText(buffer);
    const fields = parseEmbeddedPdfFields(text, 'supplier-invoice-SBILL-2026-1908.pdf');
    expect(fields.lines.length).toBeGreaterThanOrEqual(5);
    expect(fields.total).toBe(1429000);
  });

  it('reads SBILL number, supplier, total and line items', async () => {
    const buffer = readFileSync(fixture);
    const result = await pdfEmbeddedTextProvider.extract({
      buffer,
      detectedMimeType: 'application/pdf',
      originalFilename: 'supplier-invoice-SBILL-2026-1908.pdf',
      kind: 'pdf',
    });

    expect(result.header.documentTypeHint).toBe('SUPPLIER_TAX_INVOICE');
    expect(result.header.externalDocumentNumber).toBe('SBILL-2026-1908');
    expect(result.header.supplierName).toMatch(/PHARMACURE/i);
    expect(result.header.currency).toBe('UGX');
    expect(result.header.total).toBe(1429000);
    expect(result.lines.length).toBeGreaterThanOrEqual(5);
    expect(result.lines.map((l) => l.description).join(' ')).toMatch(/Mounjaro/i);
    expect(result.lines.map((l) => l.description).join(' ')).toMatch(/Tigecycline/i);
  }, 120_000);
});
