import { describe, expect, it } from '@jest/globals';
import { DOCINT_LOT_ENRICHMENT_REVISION } from '../../../../../shared/domain/documentIntelligenceSsot.js';
import { emptyProposedLot } from '../../../../../shared/domain/documentIntelligenceLotSsot.js';
import {
  extractionNeedsLotHeal,
  linesNeedLotEnrichment,
} from './hybridPdfLotEnrichment.js';

describe('extractionNeedsLotHeal — durable stale protection', () => {
  const withExp = {
    sourceLineNumber: 1,
    description: 'Gutta Percha 15-40',
    proposedLots: [
      emptyProposedLot({
        batchNumber: 'Pe2310m072',
        expiryDate: '2028-01-31',
        expiryPrecision: 'DAY',
        originalExpiryText: '31-Jan-2028',
        reviewStatus: 'EXTRACTED',
      }),
    ],
  };
  const withoutExp = {
    sourceLineNumber: 1,
    description: 'Gutta Percha 15-40',
    proposedLots: [
      emptyProposedLot({
        batchNumber: 'Pe2310m072',
        expiryDate: null,
        expiryPrecision: 'UNKNOWN',
        reviewStatus: 'EXTRACTED',
      }),
    ],
  };

  it('heals missing expiry when no lotEnrichment meta (stale pre-hybrid extract)', () => {
    expect(extractionNeedsLotHeal({ lines: [withoutExp] })).toBe(true);
    expect(linesNeedLotEnrichment([withoutExp])).toBe(true);
  });

  it('never re-associates lots of lines read by the geometry table pass', () => {
    const geometryLine = { ...withoutExp, raw: { photoTable: { page: 2, status: 'review' } } };
    expect(extractionNeedsLotHeal({ lines: [geometryLine] })).toBe(false);
  });

  it('does not heal when COMPLETE and lines already have DAY expiry', () => {
    expect(
      extractionNeedsLotHeal({
        lines: [withExp],
        lotEnrichment: {
          revision: DOCINT_LOT_ENRICHMENT_REVISION,
          status: 'COMPLETE',
          at: new Date().toISOString(),
          ocrPageCount: 2,
        },
      }),
    ).toBe(false);
  });

  it('re-heals when COMPLETE claim is inconsistent with empty expiry lines', () => {
    expect(
      extractionNeedsLotHeal({
        lines: [withoutExp],
        lotEnrichment: {
          revision: DOCINT_LOT_ENRICHMENT_REVISION,
          status: 'COMPLETE',
          at: new Date().toISOString(),
        },
      }),
    ).toBe(true);
  });

  it('does not loop forever after UNAVAILABLE at current revision', () => {
    expect(
      extractionNeedsLotHeal({
        lines: [withoutExp],
        lotEnrichment: {
          revision: DOCINT_LOT_ENRICHMENT_REVISION,
          status: 'UNAVAILABLE',
          at: new Date().toISOString(),
          ocrPageCount: 2,
        },
      }),
    ).toBe(false);
  });

  it('re-heals when revision is behind (algorithm bump)', () => {
    expect(
      extractionNeedsLotHeal({
        lines: [withoutExp],
        lotEnrichment: {
          revision: DOCINT_LOT_ENRICHMENT_REVISION - 1,
          status: 'UNAVAILABLE',
          at: new Date().toISOString(),
        },
      }),
    ).toBe(true);
  });
});
