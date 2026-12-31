import { describe, expect, it } from 'vitest';
import {
  canViewProductCost,
  COST_VIEW_PERMISSION,
  redactCostFields,
} from './costVisibility.js';

describe('costVisibility', () => {
  it('requires inventory.cost_view', () => {
    expect(canViewProductCost(['inventory.read', 'pos.create'])).toBe(false);
    expect(canViewProductCost(['inventory.cost_view'])).toBe(true);
    expect(canViewProductCost(new Set([COST_VIEW_PERMISSION]))).toBe(true);
  });

  it('strips cost and profit while keeping selling price and quantity', () => {
    const redacted = redactCostFields({
      name: 'Soap',
      sellingPrice: 5000,
      costPrice: 3000,
      averageCost: 3100,
      quantityOnHand: 12,
      marginPct: 40,
      nested: { profit: 2000, unitPrice: 5000, totalCost: 3000 },
      lines: [{ sellingPrice: 5000, cost_price: 3000, qty: 2 }],
      uoms: [{ uomId: 'u1', price: 5000, cost: 3000, displayCost: '3000' }],
      summary: { totalInValue: 86000, totalOutValue: 42000, currentValuation: 28000, avgProfitMargin: 40 },
    });
    expect(redacted).toEqual({
      name: 'Soap',
      sellingPrice: 5000,
      quantityOnHand: 12,
      nested: { unitPrice: 5000 },
      lines: [{ sellingPrice: 5000, qty: 2 }],
      uoms: [{ uomId: 'u1', price: 5000 }],
      summary: { totalOutValue: 42000 },
    });
  });
});
