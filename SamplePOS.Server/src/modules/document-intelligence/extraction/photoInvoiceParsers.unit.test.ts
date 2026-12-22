import { describe, expect, it } from '@jest/globals';
import {
  extractPhotoInvoiceLines,
  findQtyUom,
  pickRateAndAmount,
} from './photoInvoiceParsers.js';
import { parseEmbeddedPdfFields } from './pdfEmbeddedTextParsers.js';
import { extractTallyStyleLines } from './pdfEmbeddedTextParsers.js';

/** Synthetic OCR of photographed Tally invoice (Batch/Expiry under products). */
const PHOTO_INVOICE_OCR = `
INVOICE
Invoice No. 4410
Dated 14-Dec-26
Buyer Sale Henber Pharma Company Ltd
1 Uk - Flagyl 400mg Tab 1x200 1 PA 40,000.00 40,000.00
Batch: Ae835
Expiry: 31-Jul-28
2 Melmet-Metformin Hydro 1000 MG SR(1x30) 1 PA 13,500.00 13,500.00
Batch: METYO152
Expiry: 30-Aug-28
3 Benylin 4 Flu Syrup 200ml 3 BC 32,000.00 96,000.00
Batch: 348853
Expiry: 31-Jan-29
-- 2 of 2 --
INVOICE(Page 2)
4410
24 Ajanta - Atorvan Tab 20/10mg (1x10) 2 PA 5,000.00 10,000.00
Batch: ATV2201
Expiry: 30-Nov-28
Total 1,234,500.00
`;

describe('photo invoice parsers', () => {
  it('extracts products with batch/expiry association (not as separate products)', () => {
    const lines = extractPhotoInvoiceLines(PHOTO_INVOICE_OCR);
    expect(lines.length).toBeGreaterThanOrEqual(4);
    const flagyl = lines.find((l) => /flagyl/i.test(l.description || ''));
    expect(flagyl?.quantity).toBe(1);
    expect(flagyl?.uom).toMatch(/PA/i);
    expect(flagyl?.unitPrice).toBe(40000);
    expect(flagyl?.lineTotal).toBe(40000);
    expect(flagyl?.proposedLots?.[0]?.batchNumber).toMatch(/Ae835/i);
    expect(flagyl?.proposedLots?.[0]?.expiryDate).toBe('2028-07-31');

    const benylin = lines.find((l) => /benylin/i.test(l.description || ''));
    expect(benylin?.quantity).toBe(3);
    expect(benylin?.lineTotal).toBe(96000);
    expect(benylin?.proposedLots?.[0]?.batchNumber).toBe('348853');
    expect(benylin?.proposedLots?.[0]?.expiryDate).toBe('2029-01-31');

    // Batch rows are not independent products
    expect(lines.every((l) => !/^batch$/i.test(l.description || ''))).toBe(true);
  });

  it('extractTallyStyleLines prefers photo table over weak single-line layouts', () => {
    const lines = extractTallyStyleLines(PHOTO_INVOICE_OCR);
    expect(lines.length).toBeGreaterThanOrEqual(4);
    expect(lines.some((l) => /flagyl/i.test(l.description || ''))).toBe(true);
  });

  it('classifies photographed invoice with batch/expiry table as supplier tax invoice', () => {
    const fields = parseEmbeddedPdfFields(PHOTO_INVOICE_OCR, 'image to PDF.pdf');
    expect(fields.documentTypeHint).toBe('SUPPLIER_TAX_INVOICE');
    expect(fields.classificationMeta.confidence).toBeGreaterThanOrEqual(0.5);
    expect(fields.externalDocumentNumber).toBe('4410');
    expect(fields.documentDate).toBe('2026-12-14');
    expect(fields.lines.length).toBeGreaterThanOrEqual(4);
  });

  it('does not treat money+per column (40,000.00 PA) as quantity', () => {
    const hit = findQtyUom('Uk - Flagyl 400mg Tab 1x200 1 PA 40,000.00 40,000.00');
    expect(hit?.quantity).toBe(1);
    expect(hit?.uom).toMatch(/PA/i);

    const bad = findQtyUom('something 40,000.00 PA 40,000.00');
    expect(bad).toBeNull();

    const picked = pickRateAndAmount([40000, 40000], 1);
    expect(picked.unitPrice).toBe(40000);
    expect(picked.lineTotal).toBe(40000);

    const inferred = pickRateAndAmount([32000, 96000], null);
    expect(inferred.quantity).toBe(3);
    expect(inferred.unitPrice).toBe(32000);
    expect(inferred.lineTotal).toBe(96000);

    // OCR turned 2,600.00 into 2.6 — repair from amount math with known qty.
    const repaired = pickRateAndAmount([2.6, 10400], 4);
    expect(repaired.unitPrice).toBe(2600);
    expect(repaired.lineTotal).toBe(10400);
    expect(repaired.quantity).toBe(4);

    // Do not invent qty from scrap rate 1.5 vs 6000 without repair path.
    const scrap = pickRateAndAmount([1.5, 6000], null);
    expect(scrap.unitPrice).toBe(1500);
    expect(scrap.lineTotal).toBe(6000);
    expect(scrap.quantity).toBe(4);
  });

  it('keeps product name left of money and correct commercial fields on noisy OCR rows', () => {
    const noisy = `
INVOICE
Bare Back Condoms(1x3) 3 PA 7,500.00 22,500.00
Batch: 2206930615
Expiry: 30-Jul-27
Cefix 400mg Tab 1x5 1 PA 32,500.00 32,500.00
Batch: 4260057
Expiry: 31-Jan-28
HALDOL INJ 50 MG 1x5 Amps 1 AM 50,000.00 50,000.00
`;
    const lines = extractPhotoInvoiceLines(noisy);
    const bare = lines.find((l) => /bare\s*back/i.test(l.description || ''));
    expect(bare?.quantity).toBe(3);
    expect(bare?.unitPrice).toBe(7500);
    expect(bare?.lineTotal).toBe(22500);
    expect(bare?.description).toMatch(/Bare Back/i);

    const cefix = lines.find((l) => /cefix/i.test(l.description || ''));
    expect(cefix?.quantity).toBe(1);
    expect(cefix?.unitPrice).toBe(32500);
    expect(cefix?.lineTotal).toBe(32500);

    const haldol = lines.find((l) => /haldol/i.test(l.description || ''));
    expect(haldol?.quantity).toBe(1);
    expect(haldol?.unitPrice).toBe(50000);
    expect(haldol?.lineTotal).toBe(50000);
  });

  it('reads expiry and mfg through a one- or two-character OCR artefact after the label', () => {
    const noisy = `
INVOICE
1 Uk - Flagyl 400mg Tab 1x200 1 PA 40,000.00 40,000.00
Batch: Ae835
Mfg Dt. © 25-Nov-26 Expiry © 31-Jul-28
2 Melmet-Metformin Hydro 1000 MG SR(1x30) 1 PA 13,500.00 13,500.00
Batch: METYO152
Expiry 2 30-Aug-28
3 Benylin 4 Flu Syrup 200ml 3 BC 32,000.00 96,000.00
Batch: 348853
Expiry: 31-Jan-29
`;
    const lots = extractPhotoInvoiceLines(noisy).map((l) => [
      l.proposedLots?.[0]?.batchNumber,
      l.proposedLots?.[0]?.manufacturingDate ?? null,
      l.proposedLots?.[0]?.expiryDate,
    ]);
    expect(lots).toEqual([
      ['Ae835', '2026-11-25', '2028-07-31'],
      ['METYO152', null, '2028-08-30'],
      ['348853', null, '2029-01-31'],
    ]);
  });
});
