/**
 * Ambiguous d/m lot dates are settled by the order the same document proves, at the persist
 * chokepoint, so every extraction path and every stored document gets the same answer.
 */
import { describe, expect, it } from '@jest/globals';
import {
  documentDateOrder,
  emptyProposedLot,
  normalizeStateProposedLots,
  proposedLotUsableOnDraftGr,
} from '../../../../shared/domain/documentIntelligenceLotSsot.js';
import {
  materializeProposedLotDates,
  operatorReviewedLots,
} from '../../../../shared/domain/documentIntelligenceLotExtract.js';
import type {
  DocIntelligenceExtractedLine,
  DocIntelligenceProposedLot,
} from '../../../../shared/domain/documentIntelligenceSsot.js';

const AS_OF = new Date().toISOString().slice(0, 10);

function lot(batch: string, expiryText: string, over: Partial<DocIntelligenceProposedLot> = {}) {
  return materializeProposedLotDates(
    emptyProposedLot({
      batchNumber: batch,
      originalExpiryText: expiryText,
      reviewStatus: 'EXTRACTED',
      fieldConfidence: 0.8,
      ...over,
    }),
    true,
  );
}

function line(n: number, lots: DocIntelligenceProposedLot[]): DocIntelligenceExtractedLine {
  return { sourceLineNumber: n, description: `Item ${n}`, quantity: 5, uom: 'PCS', proposedLots: lots };
}

function persist(lines: DocIntelligenceExtractedLine[], header: Record<string, string | null> = {}) {
  return normalizeStateProposedLots({ extraction: { lines, header } }).state.extraction!.lines!;
}

/** Same shape as the stored MEDSTATE invoice: 01/05/2028 next to 31/07/2029 on one page. */
const medstate = () => [
  line(1, [lot('2AY26001', '01/12/2029')]),
  line(2, [lot('GA0209A', '01/05/2028')]),
  line(4, [lot('BRGO08074A', '31/07/2029')]),
  line(8, [lot('26050601', '06/05/2028')]),
  line(25, [lot('260558', '20/02/2029')]),
];

describe('documentDateOrder', () => {
  it('reads the order only from dates that read one way, and gives up on conflicting proof', () => {
    expect(documentDateOrder(['01/05/2028', '31/07/2029'])).toEqual({ order: 'DMY', evidence: '31/07/2029' });
    expect(documentDateOrder(['12/14/2026', '9/5/2028'])).toEqual({ order: 'MDY', evidence: '12/14/2026' });
    expect(documentDateOrder(['01/05/2028', '02/06/2029'])).toBeNull();
    expect(documentDateOrder(['31/07/2029', '07/31/2029'])).toBeNull();
    expect(documentDateOrder(['2029-07-31', 'JUL 2029', null])).toBeNull();
  });
});

describe('persist settles ambiguous lot dates from the document itself', () => {
  it('MEDSTATE: 01/05/2028 is 1 May when the same invoice prints 31/07/2029', () => {
    const before = medstate();
    expect(before[1]!.proposedLots![0]!.flags).toContain('AMBIGUOUS_DATE');
    const out = persist(before);
    const byBatch = new Map(out.flatMap((l) => l.proposedLots ?? []).map((p) => [p.batchNumber, p]));
    expect(byBatch.get('GA0209A')).toMatchObject({
      expiryDate: '2028-05-01',
      expiryPrecision: 'DAY',
      originalExpiryText: '01/05/2028',
      reviewStatus: 'EXTRACTED',
    });
    expect(byBatch.get('2AY26001')?.expiryDate).toBe('2029-12-01');
    expect(byBatch.get('26050601')?.expiryDate).toBe('2028-05-06');
    for (const b of ['GA0209A', '2AY26001', '26050601']) {
      expect(byBatch.get(b)!.flags).toEqual(['DATE_ORDER_INFERRED']);
      expect(proposedLotUsableOnDraftGr(byBatch.get(b)!).expiryDate).toBe(byBatch.get(b)!.expiryDate);
    }
    // Lots that were never ambiguous are not touched or marked.
    expect(byBatch.get('BRGO08074A')).toEqual({ ...before[2]!.proposedLots![0], quantity: 5, uom: 'PCS' });
  });

  it('a low-confidence OCR read ends like the unambiguous lots beside it (stored MEDSTATE lots are all 0.4)', () => {
    const out = persist([
      line(1, [lot('GA0209A', '01/05/2028', { fieldConfidence: 0.4 })]),
      line(2, [lot('BRGO08074A', '31/07/2029', { fieldConfidence: 0.4 })]),
    ]);
    expect(out.map((l) => l.proposedLots![0]!.reviewStatus)).toEqual(['EXTRACTED', 'EXTRACTED']);
  });

  it('is idempotent: persisting again changes nothing', () => {
    const once = persist(medstate());
    expect(persist(once)).toEqual(once);
  });

  it('an operator save of the same lots lands back on the same lots', () => {
    const once = persist(medstate());
    const resaved = once.map((l) => ({ ...l, proposedLots: operatorReviewedLots(l.proposedLots ?? [], AS_OF) }));
    const again = persist(resaved).flatMap((l) => l.proposedLots ?? []);
    const before = once.flatMap((l) => l.proposedLots ?? []);
    again.forEach((p, i) => {
      // Unambiguous lots an operator saves become CONFIRMED; inferred dates stay inferred, same day.
      if (before[i]!.flags.includes('DATE_ORDER_INFERRED')) expect(p).toEqual(before[i]);
      else expect(p).toEqual({ ...before[i], reviewStatus: 'CONFIRMED' });
    });
  });

  it('a month-first document (app GRN) reads 9/5/2028 as 5 September', () => {
    const out = persist([line(1, [lot('MT77', '9/5/2028')]), line(2, [lot('B2', '9/30/2028')])], {
      originalDocumentDateText: '12/14/2026',
    });
    expect(out[0]!.proposedLots![0]).toMatchObject({ expiryDate: '2028-09-05', flags: ['DATE_ORDER_INFERRED'] });
  });

  it('a header date alone is enough proof', () => {
    const out = persist([line(1, [lot('A1', '01/05/2028')])], { originalDocumentDateText: '23/12/2026' });
    expect(out[0]!.proposedLots![0]!.expiryDate).toBe('2028-05-01');
  });

  it('no proof, or proof both ways, leaves the date for the operator', () => {
    for (const lines of [
      [line(1, [lot('A1', '01/05/2028')]), line(2, [lot('A2', '02/06/2029')])],
      [line(1, [lot('A1', '01/05/2028')]), line(2, [lot('A2', '31/07/2029')]), line(3, [lot('A3', '07/31/2029')])],
    ]) {
      const first = persist(lines).flatMap((l) => l.proposedLots ?? [])[0]!;
      expect(first).toMatchObject({ expiryDate: null, reviewStatus: 'NEEDS_CONFIRMATION' });
      expect(first.flags).toContain('AMBIGUOUS_DATE');
      expect(proposedLotUsableOnDraftGr(first).expiryDate).toBeNull();
    }
  });

  it("never overrides an operator's confirmed lot", () => {
    const confirmed = { ...lot('A1', '01/05/2028'), reviewStatus: 'CONFIRMED' as const };
    const out = persist([line(1, [confirmed]), line(2, [lot('A2', '31/07/2029')])]);
    expect(out[0]!.proposedLots![0]).toEqual({ ...confirmed, quantity: 5, uom: 'PCS' });
  });

  it('a settled date in the past is still flagged EXPIRED for confirmation', () => {
    const out = persist([line(1, [lot('OLD', '01/05/2020')]), line(2, [lot('A2', '31/07/2029')])]);
    expect(out[0]!.proposedLots![0]).toMatchObject({ expiryDate: '2020-05-01', reviewStatus: 'NEEDS_CONFIRMATION' });
    expect(out[0]!.proposedLots![0]!.flags).toEqual(expect.arrayContaining(['EXPIRED', 'DATE_ORDER_INFERRED']));
  });

  it('settles an ambiguous manufacturing date the same way', () => {
    const withMfg = lot('M1', '31/07/2029', { originalMfgText: '01/08/2026' });
    expect(withMfg.manufacturingDate).toBeNull();
    const out = persist([line(1, [withMfg])]);
    expect(out[0]!.proposedLots![0]).toMatchObject({ manufacturingDate: '2026-08-01', expiryDate: '2029-07-31' });
  });

  it('a closed upload, or one a PO was built from, keeps its dates as read', () => {
    const lotsOf = (state: Parameters<typeof normalizeStateProposedLots>[0]) =>
      normalizeStateProposedLots(state).state.extraction!.lines!.flatMap((l) => l.proposedLots ?? []);
    const ga = (lots: DocIntelligenceProposedLot[]) => lots.find((p) => p.batchNumber === 'GA0209A')!;
    for (const frozen of [
      { status: 'CANCELLED' as const },
      { status: 'COMMITTED' as const },
      { status: 'NEEDS_REVIEW' as const, linkedBusiness: { purchaseOrderId: 'po-1' } },
    ]) {
      const kept = ga(lotsOf({ ...frozen, extraction: { lines: medstate() } }));
      expect(kept).toMatchObject({ expiryDate: null, reviewStatus: 'NEEDS_CONFIRMATION' });
      expect(kept.flags).toEqual(['AMBIGUOUS_DATE']);
    }
    const open = ga(lotsOf({ status: 'NEEDS_REVIEW', linkedBusiness: {}, extraction: { lines: medstate() } }));
    expect(open).toMatchObject({ expiryDate: '2028-05-01', flags: ['DATE_ORDER_INFERRED'] });
  });
});
