/**
 * Expiry auto-pick integrity — inconsistency, precision, no drift.
 * Proves trackExpiry products get document DAY expiry only when unambiguous and stable.
 */
import { describe, expect, it } from '@jest/globals';
import {
  emptyProposedLot,
  interpretLotDate,
  pickDocumentExpiryWhenProductTracksExpiry,
  proposedLotUsableOnDraftGr,
  tallyCodeLooksLikeExpiryDate,
} from '../../../../shared/domain/documentIntelligenceLotSsot.js';
import { materializeProposedLotDates } from '../../../../shared/domain/documentIntelligenceLotExtract.js';
import { attachTallyCodeExpiryLots } from './extraction/pdfEmbeddedTextParsers.js';
import {
  documentLineCommercialSnapshot,
  productCreatePrefillFromDocumentLine,
} from '../../../../shared/domain/documentIntelligenceCommercialSsot.js';
import type { DocIntelligenceExtractedLine } from '../../../../shared/domain/documentIntelligenceSsot.js';
import { tabularProvider } from './extraction/tabularProvider.js';

function lineWithLots(
  lots: ReturnType<typeof emptyProposedLot>[],
  commercial?: Partial<DocIntelligenceExtractedLine>,
): DocIntelligenceExtractedLine {
  return {
    sourceLineNumber: 1,
    description: 'Amoxicillin 500mg',
    quantity: 10,
    uom: 'BOX',
    unitPrice: 15000,
    lineTotal: 150000,
    ...commercial,
    proposedLots: lots,
  };
}

describe('DocInt expiry auto-pick — inconsistency / precision / no drift', () => {
  it('DAY formats converge to one ISO — no format drift', () => {
    const a = interpretLotDate('31/08/2027', { preferDmy: true });
    const b = interpretLotDate('08/31/2027', { preferDmy: true });
    const c = interpretLotDate('2027-08-31', { preferDmy: true });
    expect(a?.iso).toBe('2027-08-31');
    expect(b?.iso).toBe('2027-08-31');
    expect(c?.iso).toBe('2027-08-31');
    expect(a?.precision).toBe('DAY');
    expect(b?.precision).toBe('DAY');
    expect(c?.precision).toBe('DAY');
  });

  it('MONTH precision never invents a calendar day', () => {
    for (const raw of ['AUG 2027', 'Aug 2027', '08/2027', '8/2027']) {
      const r = interpretLotDate(raw, { preferDmy: true });
      expect(r?.precision).toBe('MONTH');
      expect(r?.iso).toBeNull();
      const lot = materializeProposedLotDates(
        emptyProposedLot({ originalExpiryText: raw, reviewStatus: 'EXTRACTED' }),
        true,
      );
      expect(lot.expiryDate).toBeNull();
      expect(lot.expiryPrecision).toBe('MONTH');
      expect(lot.originalExpiryText).toBe(raw);
      expect(lot.reviewStatus).toBe('NEEDS_CONFIRMATION');
      expect(proposedLotUsableOnDraftGr(lot).expiryDate).toBeNull();
      expect(pickDocumentExpiryWhenProductTracksExpiry(lineWithLots([lot]), true)).toBeNull();
    }
  });

  it('ambiguous DMY is never auto-picked (precision gate)', () => {
    const raw = '05/06/2027';
    const r = interpretLotDate(raw, { preferDmy: true });
    expect(r?.ambiguous).toBe(true);
    expect(r?.iso).toBeNull();
    const lot = materializeProposedLotDates(
      emptyProposedLot({ originalExpiryText: raw, reviewStatus: 'EXTRACTED' }),
      true,
    );
    expect(lot.expiryDate).toBeNull();
    expect(lot.flags).toContain('AMBIGUOUS_DATE');
    expect(lot.originalExpiryText).toBe(raw);
    expect(pickDocumentExpiryWhenProductTracksExpiry(lineWithLots([lot]), true)).toBeNull();
  });

  it('trackExpiry off never picks even when DAY expiry exists', () => {
    const lot = emptyProposedLot({
      expiryDate: '2027-08-31',
      expiryPrecision: 'DAY',
      originalExpiryText: '31/08/2027',
      reviewStatus: 'EXTRACTED',
    });
    expect(pickDocumentExpiryWhenProductTracksExpiry(lineWithLots([lot]), false)).toBeNull();
    expect(pickDocumentExpiryWhenProductTracksExpiry(lineWithLots([lot]), null)).toBeNull();
    expect(pickDocumentExpiryWhenProductTracksExpiry(lineWithLots([lot]), undefined)).toBeNull();
  });

  it('conflicting distinct DAY expiries → no auto-pick (inconsistency)', () => {
    const line = lineWithLots([
      emptyProposedLot({
        batchNumber: 'A',
        expiryDate: '2027-01-01',
        expiryPrecision: 'DAY',
        originalExpiryText: '2027-01-01',
        flags: ['CONFLICTING'],
        reviewStatus: 'NEEDS_CONFIRMATION',
      }),
      emptyProposedLot({
        batchNumber: 'A',
        expiryDate: '2028-06-01',
        expiryPrecision: 'DAY',
        originalExpiryText: '2028-06-01',
        flags: ['CONFLICTING'],
        reviewStatus: 'NEEDS_CONFIRMATION',
      }),
    ]);
    expect(pickDocumentExpiryWhenProductTracksExpiry(line, true)).toBeNull();
  });

  it('multiple distinct DAY expiries without flag → no silent first-wins (inconsistency)', () => {
    const line = lineWithLots([
      emptyProposedLot({
        batchNumber: 'B1',
        expiryDate: '2027-08-31',
        expiryPrecision: 'DAY',
        originalExpiryText: '2027-08-31',
        reviewStatus: 'EXTRACTED',
      }),
      emptyProposedLot({
        batchNumber: 'B2',
        expiryDate: '2028-01-15',
        expiryPrecision: 'DAY',
        originalExpiryText: '2028-01-15',
        reviewStatus: 'EXTRACTED',
      }),
    ]);
    expect(pickDocumentExpiryWhenProductTracksExpiry(line, true)).toBeNull();
  });

  it('same DAY expiry across split batches → one pick (consistent, no drift)', () => {
    const line = lineWithLots([
      emptyProposedLot({
        batchNumber: 'TIG-A',
        quantity: 12,
        expiryDate: '2027-08-31',
        expiryPrecision: 'DAY',
        originalExpiryText: '31/08/2027',
        reviewStatus: 'EXTRACTED',
      }),
      emptyProposedLot({
        batchNumber: 'TIG-B',
        quantity: 8,
        expiryDate: '2027-08-31',
        expiryPrecision: 'DAY',
        originalExpiryText: '31/08/2027',
        reviewStatus: 'EXTRACTED',
      }),
    ]);
    expect(pickDocumentExpiryWhenProductTracksExpiry(line, true)).toBe('2027-08-31');
    expect(pickDocumentExpiryWhenProductTracksExpiry(line, true)).toBe('2027-08-31');
  });

  it('materialize is idempotent — no flag duplication or ISO rewrite of original', () => {
    const once = materializeProposedLotDates(
      emptyProposedLot({
        batchNumber: 'AMX-44',
        originalExpiryText: '31/08/2027',
        reviewStatus: 'EXTRACTED',
      }),
      true,
    );
    const twice = materializeProposedLotDates(once, true);
    expect(twice).toEqual(once);
    expect(twice.expiryDate).toBe('2027-08-31');
    expect(twice.originalExpiryText).toBe('31/08/2027');
    expect(twice.flags.filter((f) => f === 'AMBIGUOUS_DATE')).toHaveLength(0);

    const amb1 = materializeProposedLotDates(
      emptyProposedLot({ originalExpiryText: '05/06/2027', reviewStatus: 'EXTRACTED' }),
      true,
    );
    const amb2 = materializeProposedLotDates(amb1, true);
    expect(amb2.flags.filter((f) => f === 'AMBIGUOUS_DATE')).toHaveLength(1);
    expect(amb2.originalExpiryText).toBe('05/06/2027');
    expect(amb2.expiryDate).toBeNull();
  });

  it('auto-pick does not mutate commercial extract fields (no commercial drift)', () => {
    const lot = materializeProposedLotDates(
      emptyProposedLot({
        originalExpiryText: '31/08/2027',
        batchNumber: 'AMX-44',
        reviewStatus: 'EXTRACTED',
      }),
      true,
    );
    const line = lineWithLots([lot], {
      supplierProductCode: 'SG-100',
      unitPrice: 15000,
      quantity: 20,
      uom: 'BOX',
      lineTotal: 300000,
    });
    const before = documentLineCommercialSnapshot(line);
    const picked = pickDocumentExpiryWhenProductTracksExpiry(line, true);
    const after = documentLineCommercialSnapshot(line);
    expect(picked).toBe('2027-08-31');
    expect(after).toEqual(before);
    expect(after.unitCost).toBe(15000);
    expect(after.documentUom).toBe('BOX');
    expect(after.quantity).toBe(20);
    expect(after.lineTotal).toBe(300000);
  });

  it('Add Product suggestedTrackExpiry only when expiry signal exists — never invents tick', () => {
    const withExp = productCreatePrefillFromDocumentLine(
      lineWithLots([
        emptyProposedLot({
          expiryDate: '2027-08-31',
          expiryPrecision: 'DAY',
          originalExpiryText: '31/08/2027',
        }),
      ]),
    );
    expect(withExp.suggestedTrackExpiry).toBe(true);

    const monthOnly = productCreatePrefillFromDocumentLine(
      lineWithLots([
        emptyProposedLot({
          expiryDate: null,
          expiryPrecision: 'MONTH',
          originalExpiryText: 'AUG 2027',
        }),
      ]),
    );
    // Month text is still an expiry signal on the document — tick is OK; DAY pick remains null.
    expect(monthOnly.suggestedTrackExpiry).toBe(true);
    expect(
      pickDocumentExpiryWhenProductTracksExpiry(
        lineWithLots([
          emptyProposedLot({
            expiryDate: null,
            expiryPrecision: 'MONTH',
            originalExpiryText: 'AUG 2027',
            flags: ['MONTH_PRECISION'],
          }),
        ]),
        true,
      ),
    ).toBeNull();

    const none = productCreatePrefillFromDocumentLine(
      lineWithLots([], { description: 'Widget', unitPrice: 10, uom: 'EA' }),
    );
    expect(none.suggestedTrackExpiry).toBeUndefined();
  });

  it('tabular CSV expiry materialize → stable DAY pick; rematerialize matches (no drift)', async () => {
    const csv = Buffer.from(
      'Description,Qty,Batch,Expiry\nAmoxicillin 500mg,10,AMX-44,31/08/2027\n',
      'utf8',
    );
    const a = await tabularProvider.extract({
      buffer: csv,
      detectedMimeType: 'text/csv',
      originalFilename: 'lots.csv',
      kind: 'csv',
    });
    const b = await tabularProvider.extract({
      buffer: csv,
      detectedMimeType: 'text/csv',
      originalFilename: 'lots.csv',
      kind: 'csv',
    });
    const lotA = a.lines[0]?.proposedLots?.[0];
    const lotB = b.lines[0]?.proposedLots?.[0];
    expect(lotA?.expiryDate).toBe('2027-08-31');
    expect(lotA?.expiryPrecision).toBe('DAY');
    expect(lotA?.originalExpiryText).toBe('31/08/2027');
    expect(lotB).toEqual(lotA);

    const picked = pickDocumentExpiryWhenProductTracksExpiry(a.lines[0], true);
    expect(picked).toBe('2027-08-31');
    expect(proposedLotUsableOnDraftGr(lotA!).expiryDate).toBe('2027-08-31');
  });

  it('unreadable / invalid never becomes a DAY pick', () => {
    const unread = emptyProposedLot({
      reviewStatus: 'UNREADABLE',
      flags: ['UNREADABLE'],
      originalExpiryText: '#####',
      expiryDate: null,
    });
    expect(pickDocumentExpiryWhenProductTracksExpiry(lineWithLots([unread]), true)).toBeNull();

    const invalid = materializeProposedLotDates(
      emptyProposedLot({ originalExpiryText: '???', reviewStatus: 'EXTRACTED' }),
      true,
    );
    expect(invalid.expiryDate).toBeNull();
    expect(pickDocumentExpiryWhenProductTracksExpiry(lineWithLots([invalid]), true)).toBeNull();
  });

  it('compact DDMMYYYY parses; near-current years become Tally expiry auto-fill', () => {
    expect(interpretLotDate('31122027', { preferDmy: true })?.iso).toBe('2027-12-31');
    expect(tallyCodeLooksLikeExpiryDate('31122027', { preferDmy: true, asOfYear: 2026 })?.iso).toBe(
      '2027-12-31',
    );
    // Historic 8-digit codes are batch/SKU ids — not expiry autofill.
    expect(tallyCodeLooksLikeExpiryDate('04012019', { preferDmy: true, asOfYear: 2026 })).toBeNull();

    const lines = attachTallyCodeExpiryLots([
      {
        sourceLineNumber: 1,
        description: 'Widget',
        quantity: 2,
        supplierProductCode: '31122027',
        proposedLots: [
          emptyProposedLot({ batchNumber: '31122027', reviewStatus: 'EXTRACTED' }),
        ],
      },
    ]);
    expect(lines[0].proposedLots?.[0]?.batchNumber).toBeNull();
    expect(lines[0].proposedLots?.[0]?.expiryDate).toBe('2027-12-31');
    expect(pickDocumentExpiryWhenProductTracksExpiry(lines[0], true)).toBe('2027-12-31');
  });

  it('usable draft-GR gate rejects MONTH, AMBIGUOUS, and invented day on month text', () => {
    expect(
      proposedLotUsableOnDraftGr(
        emptyProposedLot({
          expiryDate: '2027-08-31',
          expiryPrecision: 'MONTH',
          originalExpiryText: 'AUG 2027',
          flags: ['MONTH_PRECISION'],
        }),
      ).expiryDate,
    ).toBeNull();

    expect(
      proposedLotUsableOnDraftGr(
        emptyProposedLot({
          expiryDate: '2027-06-05',
          expiryPrecision: 'DAY',
          originalExpiryText: '05/06/2027',
          flags: ['AMBIGUOUS_DATE'],
        }),
      ).expiryDate,
    ).toBeNull();
  });
});
