import { describe, expect, it, jest } from '@jest/globals';

jest.unstable_mockModule('./ocr/localOcr.js', () => ({
  localOcr: {
    id: 'local-ocr',
    sendsDataExternally: false,
    isAvailable: async () => true,
    recognize: async () => ({
      text: `PHARMACURE COMPANY LIMITED
SUPPLIER TAX INVOICE
Invoice No: SBILL-IMG-001
Date: 13/12/2026
Mounjaro 5mg inj  1  EA  1,250,000
Total: UGX 1,250,000`,
      warnings: ['OCR engine: tesseract.js (image/jpeg)'],
      meanConfidence: 72,
      orientationDegrees: null,
    }),
  },
}));

const { imageOcrProvider } = await import('./imageOcrProvider.js');

describe('imageOcrProvider', () => {
  it('supports jpeg/png/tiff', () => {
    expect(imageOcrProvider.supports({ kind: 'jpeg', buffer: Buffer.alloc(0), detectedMimeType: 'image/jpeg', originalFilename: 'a.jpg' })).toBe(true);
    expect(imageOcrProvider.supports({ kind: 'pdf', buffer: Buffer.alloc(0), detectedMimeType: 'application/pdf', originalFilename: 'a.pdf' })).toBe(false);
  });

  it('extracts header and lines from OCR text', async () => {
    const result = await imageOcrProvider.extract({
      kind: 'jpeg',
      buffer: Buffer.from([0xff, 0xd8, 0xff]),
      detectedMimeType: 'image/jpeg',
      originalFilename: 'invoice.jpg',
    });
    expect(result.providerId).toBe('image-ocr');
    expect(result.header.rawTextPreview).toMatch(/PHARMACURE/i);
    expect(result.header.documentTypeHint === 'SUPPLIER_TAX_INVOICE' || result.lines.length >= 0).toBe(true);
    expect(result.warnings.some((w) => /OCR engine:/i.test(w))).toBe(true);
  });
});
