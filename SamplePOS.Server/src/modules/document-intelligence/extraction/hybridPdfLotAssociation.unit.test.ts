import { describe, expect, it } from '@jest/globals';
import { emptyProposedLot } from '../../../../../shared/domain/documentIntelligenceLotSsot.js';
import type { DocIntelligenceExtractedLine } from '../../../../../shared/domain/documentIntelligenceSsot.js';
import { associateOcrLotsToProductLines } from './hybridPdfLotEnrichment.js';

const asOf = '2026-12-23';

function line(n: number, description: string, qty: number, batch?: string): DocIntelligenceExtractedLine {
  return {
    sourceLineNumber: n,
    description,
    quantity: qty,
    unitPrice: 1000,
    proposedLots: batch
      ? [
          emptyProposedLot({
            batchNumber: batch,
            expiryDate: '2028-01-31',
            expiryPrecision: 'DAY',
            originalExpiryText: '31/01/2028',
            reviewStatus: 'EXTRACTED',
          }),
        ]
      : [],
  } as DocIntelligenceExtractedLine;
}

const batches = (l: DocIntelligenceExtractedLine) => (l.proposedLots ?? []).map((p) => p.batchNumber);

describe('associateOcrLotsToProductLines — pairing needs product evidence', () => {
  it('a shared printed line number alone does not attach another product’s batch', () => {
    const out = associateOcrLotsToProductLines(
      [line(2, 'Panadol Extra Tabs', 10)],
      [line(2, 'Paracetamol Syrup 100ml', 4, 'PS77')],
      asOf,
    );
    expect(batches(out.find((l) => l.description === 'Panadol Extra Tabs')!)).toEqual([]);
  });

  it('an OCR-misread row of the same product attaches its lot and is not appended as a second product', () => {
    const out = associateOcrLotsToProductLines(
      [line(1, 'Amoxicillin 500mg Caps', 20)],
      [line(9, 'Amoxici11in 5OOmg Capsules', 20, 'AX1')],
      asOf,
    );
    expect(out).toHaveLength(1);
    expect(batches(out[0])).toEqual(['AX1']);
  });

  it('different strengths are different products: neither swallowed as a duplicate nor given the other’s batch', () => {
    const out = associateOcrLotsToProductLines(
      [line(1, 'Artesunate 120mg Inj', 10)],
      [line(81, 'Artesunate 60mg Inj', 25, '0cd066'), line(82, 'Artesunate 30mg Inj', 30, 'Ip25197')],
      asOf,
    );
    expect(out.map((l) => [l.description, l.quantity, batches(l)])).toEqual([
      ['Artesunate 120mg Inj', 10, []],
      ['Artesunate 60mg Inj', 25, ['0cd066']],
      ['Artesunate 30mg Inj', 30, ['Ip25197']],
    ]);
  });

  it('similar shades keep their own batches regardless of page order', () => {
    const embedded = [line(4, 'Ruby Flow A2', 2), line(5, 'Ruby Flow A3', 2)];
    const secondPage = [line(1, 'Ruby Flow A3', 2, 'A3BATCH')];
    const out = associateOcrLotsToProductLines(embedded, secondPage, asOf);
    expect(out.map((l) => [l.description, batches(l)])).toEqual([
      ['Ruby Flow A2', []],
      ['Ruby Flow A3', ['A3BATCH']],
    ]);
    expect(associateOcrLotsToProductLines(out, secondPage, asOf)).toEqual(out);

    const both = associateOcrLotsToProductLines(
      embedded,
      [line(1, 'Ruby Flow A3', 2, 'A3BATCH'), line(2, 'Ruby Flow A2', 2, 'A2BATCH')],
      asOf,
    );
    expect(both.map(batches)).toEqual([['A2BATCH'], ['A3BATCH']]);

    const separate = associateOcrLotsToProductLines([embedded[0]!], secondPage, asOf);
    expect(separate.map((l) => [l.description, batches(l)])).toEqual([
      ['Ruby Flow A2', []],
      ['Ruby Flow A3', ['A3BATCH']],
    ]);
  });

  it('every product row stays exactly once and quantities are untouched', () => {
    const embedded = [line(1, 'Amoxicillin 500mg Caps', 20), line(2, 'Panadol Extra Tabs', 10)];
    const out = associateOcrLotsToProductLines(
      embedded,
      [line(1, 'Panadol Extra Tabs', 10, 'PE2'), line(2, 'Amoxicillin 500mg Capsules', 20, 'AX1')],
      asOf,
    );
    expect(out.map((l) => [l.description, l.quantity, batches(l)])).toEqual([
      ['Amoxicillin 500mg Caps', 20, ['AX1']],
      ['Panadol Extra Tabs', 10, ['PE2']],
    ]);
    const again = associateOcrLotsToProductLines(out, [], asOf);
    expect(again).toEqual(out);
  });
});
