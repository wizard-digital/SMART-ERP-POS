import { describe, expect, it } from '@jest/globals';
import { applyProposedLotsToLines } from '../../../../shared/domain/documentIntelligenceLotExtract.js';
import type { DocIntelligenceExtractedLine } from '../../../../shared/domain/documentIntelligenceSsot.js';

const asOfDate = '2026-12-23';
const ln = (n: number, description: string, quantity: number): DocIntelligenceExtractedLine =>
  ({ sourceLineNumber: n, description, quantity, uom: 'Pkt' }) as DocIntelligenceExtractedLine;
const lotsOf = (l: DocIntelligenceExtractedLine) =>
  (l.proposedLots ?? []).map((p) => [p.batchNumber, p.manufacturingDate, p.expiryDate]);

describe('applyProposedLotsToLines — each lot belongs to its own product', () => {
  it('a product printed without a batch does not take the next product’s batch', () => {
    const text = `1 Gloves Latex Medium 10 Pkt 5,000.00 50,000.00
2 Ecorin 75mg 100s 10 Pkt 11,000.00 110,000.00
Batch : 04012019 10 Pkt
Mfg Dt. : 25-Nov-2026 Expiry : 31-Mar-2028`;
    const { lines } = applyProposedLotsToLines(text, [ln(1, 'Gloves Latex Medium', 10), ln(2, 'Ecorin 75mg 100s', 10)], {
      asOfDate,
      preferDmy: true,
    });
    expect(lines.map((l) => [l.description, lotsOf(l)])).toEqual([
      ['Gloves Latex Medium', []],
      ['Ecorin 75mg 100s', [['04012019', '2026-11-25', '2028-03-31']]],
    ]);
  });

  it('a short description does not steal a longer sibling’s row, and no batch lands on two products', () => {
    const text = `1 Panadol Extra 20 Pkt 3,000.00 60,000.00
Batch : PE2 Expiry : 31-Jan-2028
2 Panadol 10 Pkt 2,000.00 20,000.00
Batch : PN1 Expiry : 30-Jun-2028`;
    const { lines } = applyProposedLotsToLines(text, [ln(1, 'Panadol Extra', 20), ln(2, 'Panadol', 10)], {
      asOfDate,
      preferDmy: true,
    });
    expect(lines.map((l) => [l.description, lotsOf(l).map((x) => x[0])])).toEqual([
      ['Panadol Extra', ['PE2']],
      ['Panadol', ['PN1']],
    ]);
  });

  it('the same description printed twice gives each line its own batch, not both batches twice', () => {
    const text = `1 Artefan 24s 20 Pkt 2,000.00 40,000.00
Batch : A1 Expiry : 30-Sep-2028
2 Artefan 24s 5 Pkt 2,100.00 10,500.00
Batch : A2 Expiry : 31-Oct-2028`;
    const { lines } = applyProposedLotsToLines(text, [ln(1, 'Artefan 24s', 20), ln(2, 'Artefan 24s', 5)], {
      asOfDate,
      preferDmy: true,
    });
    expect(lines.map((l) => lotsOf(l).map((x) => x[0]))).toEqual([['A1'], ['A2']]);
  });

  it.each([
    ['MFD: 25/03/2026 EXP: 28/02/2029'],
    ['DOM : 25/03/2026 Expiry : 28/02/2029'],
    ['Manuf. Date : 25/03/2026 Expiry : 28/02/2029'],
    ['Mfg Date: 25/03/2026 Exp Date: 28/02/2029'],
  ])('%s reads the first date as manufacturing, never as expiry', (dates) => {
    const text = `1 Ecorin 75mg 100s 10 Pkt 11,000.00 110,000.00\nBatch : B77\n${dates}`;
    const { lines } = applyProposedLotsToLines(text, [ln(1, 'Ecorin 75mg 100s', 10)], { asOfDate, preferDmy: true });
    expect(lotsOf(lines[0])).toEqual([['B77', '2026-03-25', '2029-02-28']]);
  });

  it('MFD on its own row is manufacturing, not a second expiry', () => {
    const text = `1 Ecorin 75mg 100s 10 Pkt 11,000.00 110,000.00\nBatch : B77\nMFD 25/03/2026\nEXP 28/02/2029`;
    const { lines } = applyProposedLotsToLines(text, [ln(1, 'Ecorin 75mg 100s', 10)], { asOfDate, preferDmy: true });
    expect(lotsOf(lines[0])).toEqual([['B77', '2026-03-25', '2029-02-28']]);
  });
});
