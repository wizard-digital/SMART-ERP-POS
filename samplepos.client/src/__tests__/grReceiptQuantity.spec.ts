import { describe, expect, it } from 'vitest';
import {
  declaredBonusFromInput,
  declaredGrBonusQuantity,
  grBillableLineTotal,
  resolveGrLineSplits,
  splitGRReceiptQuantities,
} from '../utils/grReceiptQuantity';

describe('grReceiptQuantity', () => {
  it('splits billable vs bonus for partial PO', () => {
    expect(splitGRReceiptQuantities(100, 60, 50, false)).toEqual({
      openQty: 40,
      billableQty: 40,
      bonusQty: 10,
    });
  });

  it('computes billable line total for GRNI preview', () => {
    expect(grBillableLineTotal(10, 0, 12, 5, false)).toBe(50);
    expect(grBillableLineTotal(10, 0, 12, 5, true)).toBe(0);
  });

  it('bills only the paid units when part of a line is bonus', () => {
    expect(splitGRReceiptQuantities(10, 0, 10, false, 3)).toEqual({ openQty: 10, billableQty: 7, bonusQty: 3 });
    expect(grBillableLineTotal(10, 0, 12, 15000, false, 2)).toBe(150000);
    expect(grBillableLineTotal(10, 0, 12, 15000, false, 1)).toBe(150000);
  });

  it('keeps paid and free quantities summing to the received quantity', () => {
    for (const ordered of [0, 5, 10]) {
      for (const received of [1, 5, 10, 12.5]) {
        for (const bonus of [0, 1, 5, 20]) {
          const s = splitGRReceiptQuantities(ordered, 2, received, false, bonus);
          expect(s.billableQty + s.bonusQty).toBeCloseTo(received, 6);
          expect(s.billableQty).toBeLessThanOrEqual(Math.max(0, ordered - 2));
        }
      }
    }
  });

  it('shows the posted split on a completed receipt', () => {
    const [s] = resolveGrLineSplits(
      [{ poItemId: 'p', orderedQuantity: 10, alreadyReceivedOnPo: 12, receivedQuantity: 12, bonusQuantity: 2 }],
      { linkedToPo: true, posted: true },
    );
    expect(s.billableQty).toBe(10);
    expect(s.bonusQty).toBe(2);
  });

  it('shares open PO quantity across rows of the same PO line', () => {
    const line = { poItemId: 'p', orderedQuantity: 10, alreadyReceivedOnPo: 0, receivedQuantity: 6, bonusQuantity: 0 };
    const splits = resolveGrLineSplits([line, line], { linkedToPo: true, posted: false });
    expect(splits.map((s) => s.billableQty)).toEqual([6, 4]);
    expect(splits.map((s) => s.bonusQty)).toEqual([0, 2]);
  });

  it('only applies declared bonus without a PO', () => {
    const [s] = resolveGrLineSplits(
      [{ orderedQuantity: 0, alreadyReceivedOnPo: 0, receivedQuantity: 8, bonusQuantity: 2 }],
      { linkedToPo: false, posted: false },
    );
    expect(s.billableQty).toBe(6);
    expect(s.bonusQty).toBe(2);
  });

  it('reads legacy full-line bonus rows and does not freeze automatic excess', () => {
    expect(declaredGrBonusQuantity({ receivedQuantity: 12, isBonus: true })).toBe(12);
    expect(declaredGrBonusQuantity({ receivedQuantity: 12, bonusQuantity: '2' })).toBe(2);
    expect(declaredBonusFromInput(2, 12, 2)).toBe(0);
    expect(declaredBonusFromInput(4, 12, 2)).toBe(4);
    expect(declaredBonusFromInput(40, 12, 2)).toBe(12);
    expect(declaredBonusFromInput(-1, 12, 0)).toBe(0);
  });
});
