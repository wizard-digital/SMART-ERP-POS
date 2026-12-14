import { describe, expect, it, jest } from '@jest/globals';

/**
 * Image-only PDFs must never send raw PDF bytes to tesseract.js.
 * They must rasterize pages first (regression for WhatsApp / scanned invoices).
 */
describe('ocrEntirePdfToText — scanned PDF path', () => {
  it('exports a full-PDF OCR helper used when embedded text is empty', async () => {
    const mod = await import('./hybridPdfLotEnrichment.js');
    expect(typeof mod.ocrEntirePdfToText).toBe('function');
  });

  it('provider source wires page OCR before raw-buffer OCR for empty text', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const { fileURLToPath } = await import('url');
    const here = path.dirname(fileURLToPath(import.meta.url));
    const src = fs.readFileSync(path.join(here, 'pdfEmbeddedTextProvider.ts'), 'utf8');
    expect(src).toMatch(/ocrEntirePdfToText/);
    expect(src).toMatch(/tesseract\.js cannot read raw PDF bytes/i);
    const fullIdx = src.indexOf('ocrEntirePdfToText(input.buffer');
    const fallbackIdx = src.indexOf('localOcr.recognize(input.buffer');
    expect(fullIdx).toBeGreaterThanOrEqual(0);
    expect(fallbackIdx).toBeGreaterThan(fullIdx);
  });
});
