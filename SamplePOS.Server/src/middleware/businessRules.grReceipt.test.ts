import { describe, expect, it } from '@jest/globals';
import { PurchaseOrderBusinessRules } from './businessRules.js';

describe('PurchaseOrderBusinessRules.splitGRReceiptQuantities', () => {
  it('caps billable at open PO qty and treats excess as bonus', () => {
    const split = PurchaseOrderBusinessRules.splitGRReceiptQuantities(100, 60, 50, false);
    expect(split.openQty).toBe(40);
    expect(split.billableQty).toBe(40);
    expect(split.bonusQty).toBe(10);
  });

  it('treats full-line bonus as entirely free', () => {
    const split = PurchaseOrderBusinessRules.splitGRReceiptQuantities(10, 0, 15, true);
    expect(split.billableQty).toBe(0);
    expect(split.bonusQty).toBe(15);
  });

  it('allows first receipt over ordered with automatic bonus excess', () => {
    const split = PurchaseOrderBusinessRules.splitGRReceiptQuantities(10, 0, 12, false);
    expect(split.billableQty).toBe(10);
    expect(split.bonusQty).toBe(2);
  });

  it('honours a declared partial bonus and never bills above the open PO qty', () => {
    expect(PurchaseOrderBusinessRules.splitGRReceiptQuantities(10, 0, 10, false, 3)).toEqual({
      billableQty: 7,
      bonusQty: 3,
      openQty: 10,
    });
    expect(PurchaseOrderBusinessRules.splitGRReceiptQuantities(10, 0, 12, false, 1).bonusQty).toBe(2);
    const splits = PurchaseOrderBusinessRules.allocateGRReceiptSplits([
      { poItemId: 'a', orderedQuantity: 10, alreadyReceivedOnPo: 0, receivedQuantity: 6, isFullLineBonus: false, bonusQuantity: 2 },
      { poItemId: 'a', orderedQuantity: 10, alreadyReceivedOnPo: 0, receivedQuantity: 8, isFullLineBonus: false },
    ]);
    expect(splits.map((s) => s.billableQty)).toEqual([4, 6]);
    expect(splits.map((s) => s.bonusQty)).toEqual([2, 2]);
  });
});
