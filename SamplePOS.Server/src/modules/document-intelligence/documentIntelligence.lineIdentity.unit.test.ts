import { describe, expect, it } from '@jest/globals';
import {
  DOCINT_LINE_COLLISION_REASON,
  DOCINT_PRODUCT_REGION_REVISION,
  sanitizeDocIntelligenceProductRegion,
} from '../../../../shared/domain/documentIntelligenceSummarySsot.js';
import { normalizeStateProposedLots } from '../../../../shared/domain/documentIntelligenceLotSsot.js';
import { isReadyForAdapter, type DocIntelligenceState } from '../../../../shared/domain/documentIntelligenceSsot.js';

type Line = { sourceLineNumber: number; description: string; quantity: number | null; unitPrice: number | null; lineTotal?: number | null };
type Match = { sourceLineNumber: number; status: string; localProductId: string | null };

function state(lines: Line[], matches: Match[]): DocIntelligenceState {
  return {
    status: 'NEEDS_REVIEW',
    classification: 'SUPPLIER_TAX_INVOICE',
    statusHistory: [],
    corrections: [],
    extraction: {
      providerId: 't',
      extractedAt: '2026-12-23T00:00:00.000Z',
      warnings: [],
      header: {},
      lines,
      productRegion: { revision: DOCINT_PRODUCT_REGION_REVISION, at: '2026-12-23T00:00:00.000Z' },
    },
    matching: {
      matchedAt: '2026-12-23T00:00:00.000Z',
      supplier: { status: 'MATCHED_MANUAL', supplierId: 'sup-1', matchedOn: 'MANUAL', candidates: [], reason: null },
      lines: matches.map((m) => ({ matchedOn: m.localProductId ? 'MANUAL' : null, candidates: [], reason: null, uomCompatible: true, ...m })),
    },
  } as unknown as DocIntelligenceState;
}

/** What opening the document does: product-region heal, then the persist chokepoint. */
function open(s: DocIntelligenceState): DocIntelligenceState {
  const sanitized = sanitizeDocIntelligenceProductRegion(s).state;
  return normalizeStateProposedLots(sanitized).state;
}

const pairs = (s: DocIntelligenceState) =>
  (s.matching?.lines ?? []).map((m) => [m.sourceLineNumber, m.status, m.localProductId]);
const numbers = (s: DocIntelligenceState) => (s.extraction?.lines ?? []).map((l) => [l.sourceLineNumber, l.description]);

const amoxil: Line = { sourceLineNumber: 1, description: 'Amoxil 500mg caps', quantity: 2, unitPrice: 1000, lineTotal: 2000 };
const panadol: Line = { sourceLineNumber: 3, description: 'Panadol Extra tabs', quantity: 4, unitPrice: 500, lineTotal: 2000 };
const subtotal: Line = { sourceLineNumber: 3, description: 'SubtotalUGX', quantity: null, unitPrice: null, lineTotal: 4000 };

describe('DocInt line identity: a summary row sharing a product line number', () => {
  it('the summary is dropped, the product keeps its number and its match, and repeated opens are stable', () => {
    let s = state([amoxil, subtotal, panadol], [
      { sourceLineNumber: 1, status: 'MATCHED_MANUAL', localProductId: 'amoxil' },
      { sourceLineNumber: 3, status: 'MATCHED_MANUAL', localProductId: 'panadol' },
    ]);
    s = open(s);
    expect(numbers(s)).toEqual([[1, 'Amoxil 500mg caps'], [3, 'Panadol Extra tabs']]);
    expect(pairs(s)).toEqual([[1, 'MATCHED_MANUAL', 'amoxil'], [3, 'MATCHED_MANUAL', 'panadol']]);
    expect(isReadyForAdapter(s)).toBe(true);
    const once = JSON.stringify(s);
    for (let i = 0; i < 3; i++) s = open(s);
    expect(JSON.stringify(s)).toBe(once);
  });

  it('legacy matching that also had a row for the summary: never two rows on one line, review must confirm', () => {
    let s = state([amoxil, subtotal, panadol], [
      { sourceLineNumber: 1, status: 'MATCHED_MANUAL', localProductId: 'amoxil' },
      { sourceLineNumber: 3, status: 'MISSING', localProductId: null },
      { sourceLineNumber: 3, status: 'MATCHED_MANUAL', localProductId: 'panadol' },
    ]);
    s = open(s);
    expect(numbers(s)).toEqual([[1, 'Amoxil 500mg caps'], [3, 'Panadol Extra tabs']]);
    expect(pairs(s)).toEqual([[1, 'MATCHED_MANUAL', 'amoxil'], [3, 'UNRESOLVED', null]]);
    expect(s.matching?.lines[1]?.reason).toBe(DOCINT_LINE_COLLISION_REASON);
    expect(isReadyForAdapter(s)).toBe(false);
  });
});

describe('DocInt line identity: two product rows printed with the same number', () => {
  const a: Line = { sourceLineNumber: 3, description: 'Ablept 500mg', quantity: 10, unitPrice: 100 };
  const b: Line = { sourceLineNumber: 3, description: 'Manix 20mg', quantity: 5, unitPrice: 200 };

  it('different matches are not handed out by order (no swap): both lines need confirmation', () => {
    const s = open(state([a, b], [
      { sourceLineNumber: 3, status: 'MATCHED_MANUAL', localProductId: 'manix' },
      { sourceLineNumber: 3, status: 'MATCHED_MANUAL', localProductId: 'ablept' },
    ]));
    expect(numbers(s)).toEqual([[3, 'Ablept 500mg'], [4, 'Manix 20mg']]);
    expect(pairs(s)).toEqual([[3, 'UNRESOLVED', null], [4, 'UNRESOLVED', null]]);
    expect(isReadyForAdapter(s)).toBe(false);
  });

  it('one match for two rows (rows recovered after matching): the match is not copied onto the other row', () => {
    const s = open(state([a, b], [{ sourceLineNumber: 3, status: 'MATCHED_MANUAL', localProductId: 'ablept' }]));
    expect(pairs(s)).toEqual([[3, 'UNRESOLVED', null], [4, 'UNRESOLVED', null]]);
    expect(isReadyForAdapter(s)).toBe(false);
  });

  it('identical decisions on both rows are kept on both lines', () => {
    const s = open(state([a, b], [
      { sourceLineNumber: 3, status: 'SKIPPED', localProductId: null },
      { sourceLineNumber: 3, status: 'SKIPPED', localProductId: null },
    ]));
    expect(pairs(s)).toEqual([[3, 'SKIPPED', null], [4, 'SKIPPED', null]]);
  });

  it('an extraction row without a matching row is never ready (not silently left off the PO)', () => {
    const s = open(state([amoxil, panadol], [{ sourceLineNumber: 1, status: 'MATCHED_MANUAL', localProductId: 'amoxil' }]));
    expect(isReadyForAdapter(s)).toBe(false);
  });
});
