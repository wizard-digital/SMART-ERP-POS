import { describe, expect, it } from '@jest/globals';
import {
  DOCINT_PRODUCT_REGION_REVISION,
  extractionNeedsProductRegionHeal,
  filterProductLines,
  isFinancialSummaryLabel,
  isFinancialSummaryProductCandidate,
  normalizeSummaryProbe,
  sanitizeDocIntelligenceProductRegion,
  sanitizeExtractionProductLines,
  scoreProductLineSet,
} from '../../../../shared/domain/documentIntelligenceSummarySsot.js';
import type { DocIntelligenceState } from '../../../../shared/domain/documentIntelligenceSsot.js';

describe('documentIntelligenceSummarySsot', () => {
  it('normalises concatenated currency glue', () => {
    expect(normalizeSummaryProbe('SubtotalUGX')).toMatch(/Subtotal\s+UGX/i);
    expect(normalizeSummaryProbe('Balance DueUGX')).toMatch(/Balance Due\s+UGX/i);
    expect(normalizeSummaryProbe('TotalUGX129000')).toMatch(/Total\s+UGX/i);
  });

  it('recognises financial summary labels including glued OCR forms', () => {
    for (const label of [
      'Subtotal',
      'SubtotalUGX',
      'SubtotalUGX 129,000.00',
      'Balance Due',
      'Balance DueUGX',
      'Balance DueUGX 129,000.00',
      'Amount Paid',
      'Grand Total',
      'Tax Total',
      'Amount in Words',
      'Total UGX 129,000.00',
      'Balance UGX 129,000.00',
    ]) {
      expect(isFinancialSummaryLabel(label)).toBe(true);
    }
    expect(isFinancialSummaryLabel('TOTAL')).toBe(false);
    expect(isFinancialSummaryLabel('Balance')).toBe(false);
    expect(isFinancialSummaryLabel('Paid')).toBe(false);
  });

  it('does not reject genuine products that mention Total/Balance/Tax mid-name', () => {
    expect(isFinancialSummaryLabel('Vitamin Total Complex tabs')).toBe(false);
    expect(isFinancialSummaryLabel('Balance Formula Capsules')).toBe(false);
    expect(isFinancialSummaryLabel('Taxol Injection 100mg')).toBe(false);
    expect(isFinancialSummaryLabel('Panadol Cold and Flue tabs')).toBe(false);
  });

  it('filters summary rows from product candidates', () => {
    const lines = filterProductLines([
      {
        sourceLineNumber: 1,
        description: 'Panadol Cold and Flue tabs',
        quantity: 48,
        uom: 'EA',
        unitPrice: 625,
        lineTotal: 30000,
      },
      {
        sourceLineNumber: 2,
        description: 'SubtotalUGX',
        quantity: null,
        unitPrice: 129000,
        lineTotal: 129000,
      },
      {
        sourceLineNumber: 3,
        description: 'Balance DueUGX',
        quantity: null,
        unitPrice: 129000,
        lineTotal: 129000,
      },
      {
        sourceLineNumber: 4,
        description: 'KY Jelly 50g',
        quantity: 3,
        uom: 'EA',
        unitPrice: 5000,
        lineTotal: 15000,
      },
    ]);
    expect(lines).toHaveLength(2);
    expect(lines.map((l) => l.description)).toEqual([
      'Panadol Cold and Flue tabs',
      'KY Jelly 50g',
    ]);
    expect(
      isFinancialSummaryProductCandidate({
        description: 'SubtotalUGX',
        quantity: null,
        unitPrice: 129000,
        lineTotal: 129000,
      }),
    ).toBe(true);
  });

  it('scores cleaner product sets above summary-inflated sets', () => {
    const clean = scoreProductLineSet([
      {
        sourceLineNumber: 1,
        description: 'Panadol Cold and Flue tabs',
        quantity: 48,
        uom: 'EA',
        unitPrice: 625,
        lineTotal: 30000,
      },
      {
        sourceLineNumber: 2,
        description: 'KY Jelly 50g',
        quantity: 3,
        uom: 'EA',
        unitPrice: 5000,
        lineTotal: 15000,
      },
      {
        sourceLineNumber: 3,
        description: 'Epicephin 2g',
        quantity: 4,
        uom: 'EA',
        unitPrice: 21000,
        lineTotal: 84000,
      },
    ]);
    const inflated = scoreProductLineSet([
      {
        sourceLineNumber: 1,
        description: 'Balance UGX',
        unitPrice: 129000,
        lineTotal: 129000,
      },
      {
        sourceLineNumber: 2,
        description: 'Panadol Cold and Flue tabs',
        quantity: 48,
        unitPrice: 625,
        lineTotal: 30000,
      },
      {
        sourceLineNumber: 3,
        description: 'SubtotalUGX',
        unitPrice: 129000,
        lineTotal: 129000,
      },
      {
        sourceLineNumber: 4,
        description: 'Balance DueUGX',
        unitPrice: 129000,
        lineTotal: 129000,
      },
    ]);
    expect(clean).toBeGreaterThan(inflated);
  });

  it('sanitises extraction and stamps productRegion revision (idempotent)', () => {
    const raw = {
      providerId: 'test',
      providerVersion: '1',
      extractedAt: '2026-01-01T00:00:00.000Z',
      warnings: [] as string[],
      header: { documentTypeHint: 'SUPPLIER_INVOICE' as const },
      lines: [
        {
          sourceLineNumber: 1,
          description: 'Panadol Cold and Flue tabs',
          quantity: 48,
          unitPrice: 625,
          lineTotal: 30000,
        },
        {
          sourceLineNumber: 2,
          description: 'SubtotalUGX',
          quantity: null,
          unitPrice: 129000,
          lineTotal: 129000,
        },
        {
          sourceLineNumber: 3,
          description: 'Balance DueUGX',
          quantity: null,
          unitPrice: 129000,
          lineTotal: 129000,
        },
      ],
    };
    expect(extractionNeedsProductRegionHeal(raw)).toBe(true);
    const first = sanitizeExtractionProductLines(raw);
    expect(first.changed).toBe(true);
    expect(first.removedSourceLineNumbers).toEqual([2, 3]);
    expect(first.extraction.lines).toHaveLength(1);
    expect(first.extraction.productRegion.revision).toBe(DOCINT_PRODUCT_REGION_REVISION);
    expect(first.extraction.productRegion.removedCount).toBe(2);
    expect(extractionNeedsProductRegionHeal(first.extraction)).toBe(false);
    const second = sanitizeExtractionProductLines(first.extraction);
    expect(second.changed).toBe(false);
    expect(second.extraction.lines).toHaveLength(1);
  });

  it('heals full DocInt state and prunes matching for removed summary lines', () => {
    const state = {
      version: 1,
      status: 'NEEDS_REVIEW',
      classification: 'SUPPLIER_INVOICE',
      updatedAt: '2026-01-01T00:00:00.000Z',
      extraction: {
        providerId: 'test',
        providerVersion: '1',
        extractedAt: '2026-01-01T00:00:00.000Z',
        warnings: [],
        header: { documentTypeHint: 'SUPPLIER_INVOICE' },
        lines: [
          {
            sourceLineNumber: 1,
            description: 'KY Jelly 50g',
            quantity: 3,
            unitPrice: 5000,
            lineTotal: 15000,
          },
          {
            sourceLineNumber: 2,
            description: 'Balance DueUGX',
            quantity: null,
            unitPrice: 129000,
            lineTotal: 129000,
          },
        ],
      },
      matching: {
        matchedAt: '2026-01-01T00:00:00.000Z',
        supplier: { status: 'UNMATCHED' },
        lines: [
          { sourceLineNumber: 1, status: 'UNMATCHED', candidates: [] },
          { sourceLineNumber: 2, status: 'UNMATCHED', candidates: [] },
        ],
      },
    } as unknown as DocIntelligenceState;

    const { state: next, changed } = sanitizeDocIntelligenceProductRegion(state);
    expect(changed).toBe(true);
    expect(next.extraction?.lines).toHaveLength(1);
    expect(next.extraction?.lines?.[0]?.description).toBe('KY Jelly 50g');
    expect(next.matching?.lines).toHaveLength(1);
    expect(next.matching?.lines?.[0]?.sourceLineNumber).toBe(1);
    expect(next.extraction?.productRegion?.revision).toBe(DOCINT_PRODUCT_REGION_REVISION);

    const again = sanitizeDocIntelligenceProductRegion(next);
    expect(again.changed).toBe(false);
  });

  it('re-heals when productRegion revision is missing even if lines look clean', () => {
    const clean = {
      providerId: 'test',
      providerVersion: '1',
      extractedAt: '2026-01-01T00:00:00.000Z',
      warnings: [] as string[],
      header: { documentTypeHint: 'SUPPLIER_INVOICE' as const },
      lines: [
        {
          sourceLineNumber: 1,
          description: 'Epicephin 2g',
          quantity: 4,
          unitPrice: 21000,
          lineTotal: 84000,
        },
      ],
    };
    expect(extractionNeedsProductRegionHeal(clean)).toBe(true);
    const stamped = sanitizeExtractionProductLines(clean);
    expect(stamped.changed).toBe(true);
    expect(stamped.removedSourceLineNumbers).toEqual([]);
    expect(stamped.extraction.productRegion.revision).toBe(DOCINT_PRODUCT_REGION_REVISION);
    expect(extractionNeedsProductRegionHeal(stamped.extraction)).toBe(false);
  });
});
