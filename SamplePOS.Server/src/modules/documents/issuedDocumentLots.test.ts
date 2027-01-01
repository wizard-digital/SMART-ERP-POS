import { describe, expect, it } from '@jest/globals';
import { assignIssuedLotsToLines, summarizeIssuedLots } from './issuedDocumentLots.js';

describe('issued document lots', () => {
  it('joins every FEFO batch and expiry onto the sold product line', () => {
    const assigned = assignIssuedLotsToLines(
      [{ productId: 'p1', quantity: 5, baseQty: 5 }],
      [
        { productId: 'p1', batchNumber: 'LOT-A', expiryDate: '2027-05-20', quantity: 2 },
        { productId: 'p1', batchNumber: 'LOT-B', expiryDate: '2027-08-01', quantity: 3 },
      ],
    );
    expect(assigned).toEqual([
      { batchNumber: 'LOT-A; LOT-B', expiryDate: '2027-05-20; 2027-08-01' },
    ]);
  });

  it('keeps lots on the matching product when two lines share a sale', () => {
    const assigned = assignIssuedLotsToLines(
      [
        { productId: 'p1', quantity: 2, baseQty: 2 },
        { productId: 'p2', quantity: 1, baseQty: 1 },
      ],
      [
        { productId: 'p1', batchNumber: 'A1', expiryDate: '2027-01-31', quantity: 2 },
        { productId: 'p2', batchNumber: 'B9', expiryDate: '2028-09-30', quantity: 1 },
      ],
    );
    expect(assigned[0]).toEqual({ batchNumber: 'A1', expiryDate: '2027-01-31' });
    expect(assigned[1]).toEqual({ batchNumber: 'B9', expiryDate: '2028-09-30' });
  });

  it('leaves custom lines without a product blank', () => {
    expect(
      assignIssuedLotsToLines(
        [{ productId: null, quantity: 1 }],
        [{ productId: 'p1', batchNumber: 'A1', expiryDate: '2027-01-31', quantity: 1 }],
      ),
    ).toEqual([{ batchNumber: null, expiryDate: null }]);
  });

  it('does not invent a batch or expiry when the issued lot has none', () => {
    expect(
      summarizeIssuedLots([
        { productId: 'p1', batchNumber: null, expiryDate: null, quantity: 1 },
      ]),
    ).toEqual({ batchNumber: null, expiryDate: null });
  });

  it('keeps each FEFO expiry aligned with its batch when one lot has no expiry', () => {
    expect(
      summarizeIssuedLots([
        { productId: 'p1', batchNumber: 'LOT-A', expiryDate: '2027-05-20', quantity: 2 },
        { productId: 'p1', batchNumber: 'LOT-B', expiryDate: null, quantity: 3 },
      ]),
    ).toEqual({ batchNumber: 'LOT-A; LOT-B', expiryDate: '2027-05-20; —' });
  });

  it('splits issued lots across two lines of the same product and does not reuse a consumed lot', () => {
    const assigned = assignIssuedLotsToLines(
      [
        { productId: 'p1', quantity: 2, baseQty: 2 },
        { productId: 'p1', quantity: 3, baseQty: 3 },
      ],
      [
        { productId: 'p1', batchNumber: 'LOT-A', expiryDate: '2027-05-20', quantity: 2 },
        { productId: 'p1', batchNumber: 'LOT-B', expiryDate: '2027-08-01', quantity: 3 },
      ],
    );
    expect(assigned).toEqual([
      { batchNumber: 'LOT-A', expiryDate: '2027-05-20' },
      { batchNumber: 'LOT-B', expiryDate: '2027-08-01' },
    ]);
  });

  it('leaves a later same-product line blank when issued quantity is already consumed', () => {
    expect(
      assignIssuedLotsToLines(
        [
          { productId: 'p1', quantity: 2, baseQty: 2 },
          { productId: 'p1', quantity: 1, baseQty: 1 },
        ],
        [{ productId: 'p1', batchNumber: 'LOT-A', expiryDate: '2027-05-20', quantity: 2 }],
      ),
    ).toEqual([
      { batchNumber: 'LOT-A', expiryDate: '2027-05-20' },
      { batchNumber: null, expiryDate: null },
    ]);
  });
});
