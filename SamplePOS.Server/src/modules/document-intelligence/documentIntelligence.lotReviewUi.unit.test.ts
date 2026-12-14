import { describe, expect, it } from '@jest/globals';
import {
  detectedLotSignals,
  docIntLotReviewVisibility,
  emptyProposedLot,
  pickDocumentExpiryWhenProductTracksExpiry,
} from '../../../../shared/domain/documentIntelligenceLotSsot.js';
import { productCreatePrefillFromDocumentLine } from '../../../../shared/domain/documentIntelligenceCommercialSsot.js';
import { requiresExpiryOnReceipt } from '../../../../shared/inventory-lot/lotRules.js';

describe('DocInt lot review visibility — document vs inventory', () => {
  it('1 invoice with no batch/expiry shows no empty form', () => {
    const v = docIntLotReviewVisibility([]);
    expect(v.showDetectedLots).toBe(false);
    expect(v.showManualEntry).toBe(false);
    expect(v.visibleLots).toHaveLength(0);
    expect(v.warning).toBeNull();
  });

  it('2 invoice with batch displays the detected batch', () => {
    const v = docIntLotReviewVisibility([
      emptyProposedLot({ batchNumber: 'AMX-44', reviewStatus: 'EXTRACTED' }),
    ]);
    expect(v.showDetectedLots).toBe(true);
    expect(detectedLotSignals(v.visibleLots[0]).hasBatch).toBe(true);
    expect(detectedLotSignals(v.visibleLots[0]).hasExpiry).toBe(false);
  });

  it('3 invoice with expiry displays the detected expiry', () => {
    const v = docIntLotReviewVisibility([
      emptyProposedLot({
        originalExpiryText: '2027-08-31',
        expiryDate: '2027-08-31',
        expiryPrecision: 'DAY',
        reviewStatus: 'EXTRACTED',
      }),
    ]);
    expect(detectedLotSignals(v.visibleLots[0]).hasExpiry).toBe(true);
    expect(detectedLotSignals(v.visibleLots[0]).hasBatch).toBe(false);
  });

  it('4 multiple batches display separately with qty', () => {
    const v = docIntLotReviewVisibility([
      emptyProposedLot({ batchNumber: 'TIG-2026-A', quantity: 12, expiryDate: '2027-08-31' }),
      emptyProposedLot({ batchNumber: 'TIG-2026-B', quantity: 8, expiryDate: '2028-02-28' }),
    ]);
    expect(v.visibleLots).toHaveLength(2);
    expect(v.showQtyPerBatch).toBe(true);
    expect(v.visibleLots.map((l) => l.batchNumber)).toEqual(['TIG-2026-A', 'TIG-2026-B']);
  });

  it('5 label photo lots populate when detected', () => {
    const v = docIntLotReviewVisibility([
      emptyProposedLot({
        batchNumber: 'TIG-LBL-1',
        originalExpiryText: '31/08/2027',
        expiryDate: '2027-08-31',
      }),
    ]);
    expect(v.showDetectedLots).toBe(true);
    expect(detectedLotSignals(v.visibleLots[0]).hasBatch).toBe(true);
    expect(detectedLotSignals(v.visibleLots[0]).hasExpiry).toBe(true);
  });

  it('6 unreadable is flagged without inventing values', () => {
    const v = docIntLotReviewVisibility([
      emptyProposedLot({
        batchNumber: null,
        expiryDate: null,
        reviewStatus: 'UNREADABLE',
        flags: ['UNREADABLE'],
      }),
    ]);
    expect(v.showDetectedLots).toBe(true);
    expect(v.warning).toMatch(/certainty/i);
    expect(v.visibleLots[0].batchNumber).toBeNull();
    expect(v.visibleLots[0].expiryDate).toBeNull();
  });

  it('7–9 inventory tracking is not applied at document review', () => {
    const v = docIntLotReviewVisibility([], { userRequestedManualEntry: false });
    expect(v.showDetectedLots).toBe(false);
    expect(requiresExpiryOnReceipt({ trackExpiry: true }, 10)).toBe(true);
    expect(requiresExpiryOnReceipt({ trackExpiry: false }, 10)).toBe(false);
    expect(requiresExpiryOnReceipt({ trackExpiry: true }, 0)).toBe(false);
  });

  it('manual entry is opt-in only', () => {
    const hidden = docIntLotReviewVisibility([]);
    expect(hidden.showManualEntry).toBe(false);
    const shown = docIntLotReviewVisibility([], { userRequestedManualEntry: true });
    expect(shown.showManualEntry).toBe(true);
    expect(shown.showDetectedLots).toBe(false);
  });

  it('picks document DAY expiry when product trackExpiry is on (no user retype)', () => {
    const line = {
      sourceLineNumber: 1,
      proposedLots: [
        emptyProposedLot({
          batchNumber: 'AMX-44',
          expiryDate: '2027-08-31',
          expiryPrecision: 'DAY',
          originalExpiryText: '31/08/2027',
        }),
      ],
    };
    expect(pickDocumentExpiryWhenProductTracksExpiry(line, true)).toBe('2027-08-31');
    expect(pickDocumentExpiryWhenProductTracksExpiry(line, false)).toBeNull();
    expect(
      pickDocumentExpiryWhenProductTracksExpiry(
        {
          sourceLineNumber: 1,
          proposedLots: [
            emptyProposedLot({
              originalExpiryText: 'AUG 2027',
              expiryDate: null,
              expiryPrecision: 'MONTH',
            }),
          ],
        },
        true,
      ),
    ).toBeNull();
  });

  it('Add Product prefill ticks trackExpiry when document has expiry', () => {
    const prefill = productCreatePrefillFromDocumentLine({
      sourceLineNumber: 1,
      description: 'Amoxicillin 500mg',
      proposedLots: [
        emptyProposedLot({
          expiryDate: '2027-08-31',
          expiryPrecision: 'DAY',
          originalExpiryText: '31/08/2027',
        }),
      ],
    });
    expect(prefill.suggestedTrackExpiry).toBe(true);
  });
});
