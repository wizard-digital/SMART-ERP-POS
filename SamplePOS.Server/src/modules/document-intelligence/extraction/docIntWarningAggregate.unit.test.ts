import { describe, expect, it } from '@jest/globals';
import { aggregateDocIntWarnings, salvageTextLooksUsable } from './docIntWarningAggregate.js';

describe('aggregateDocIntWarnings', () => {
  it('collapses repeated low-confidence photograph warnings into one summary', () => {
    const spam = Array.from({ length: 20 }, () =>
      'Photograph looks low-confidence — confirm extracted fields; values were not invented.',
    );
    const out = aggregateDocIntWarnings({
      warnings: [
        'OCR preprocess: contrast stretch + unsharp on derived page image (source unchanged).',
        'OCR multi-PSM best score=93 (engine: tesseract.js)',
        ...spam,
        'Photograph/OCR confidence is low — confirm batch and expiry; nothing was invented.',
        'Identified as SUPPLIER_TAX_INVOICE (95%): priced line items',
        'Scanned PDF: used on-host page OCR across 2 page(s) (no embedded text layer).',
      ],
      pageCount: 2,
      lineCount: 35,
      lotsNeedingConfirm: 3,
      lotsWithBatchOrExpiry: 12,
    });
    expect(out[0]).toMatch(/Some fields need review/i);
    expect(out[0]).toMatch(/2 pages/);
    expect(out[0]).toMatch(/35 product lines/);
    expect(out.filter((w) => /Photograph looks low-confidence/i.test(w))).toHaveLength(0);
    expect(out.filter((w) => /OCR preprocess/i.test(w))).toHaveLength(0);
    expect(out.some((w) => /Identified as SUPPLIER_TAX_INVOICE/i.test(w))).toBe(true);
  });

  it('summarizes page OCR according to the batch and expiry values actually found', () => {
    const start = 'Embedded PDF text lacked Batch/Mfg/Expiry labels — running visual OCR on page images for lot fields only.';
    const none = aggregateDocIntWarnings({
      warnings: [start, 'Page OCR did not find Batch/Mfg/Expiry labels — confirm lots from the document image; values were not invented.'],
      pageCount: 1,
      lineCount: 3,
      lotsWithBatchOrExpiry: 0,
    });
    expect(none[0]).toBe('Extraction summary: 1 page processed; 3 product lines extracted; no batch/expiry found on page images.');
    const found = aggregateDocIntWarnings({ warnings: [start], pageCount: 1, lineCount: 3, lotsWithBatchOrExpiry: 3 });
    expect(found[0]).toBe('Extraction summary: 1 page processed; 3 product lines extracted; 3 with batch/expiry.');
  });

  it('rejects unusable salvage junk', () => {
    expect(salvageTextLooksUsable('')).toBe(false);
    expect(salvageTextLooksUsable('\x00\x01\x02binary')).toBe(false);
    expect(
      salvageTextLooksUsable(
        'INVOICE\nBatch: ABC\nExpiry: 31-Jul-28\nQty Amount Rate Total 1 PA 1000.00',
      ),
    ).toBe(true);
  });
});
