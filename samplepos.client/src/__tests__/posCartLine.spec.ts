import { describe, expect, it } from 'vitest';
import {
  computePosCartMarginPct,
  getPosLineMinUnitPrice,
  isPosLineBlockedByCatalogCost,
  isPosLineRevenueBelowCatalogCost,
  isPosUnitPriceBelowCatalogCost,
  normalizePosUnitPrice,
  recalcPosCartLineFields,
} from '../utils/posCartLine';

describe('posCartLine', () => {
  it('normalizes unit price to 2 decimal places', () => {
    expect(normalizePosUnitPrice(1100.456)).toBe(1100.46);
    expect(normalizePosUnitPrice(-5)).toBe(0);
  });

  it('recalculates subtotal with line discount', () => {
    const r = recalcPosCartLineFields({
      quantity: 2,
      unitPrice: 1000,
      costPrice: 800,
      discount: { type: 'FIXED_AMOUNT', value: 200, amount: 200, reason: 'test' },
    });
    expect(r.subtotal).toBe(1800);
    expect(r.unitPrice).toBe(1000);
  });

  it('caps discount when unit price drops', () => {
    const r = recalcPosCartLineFields({
      quantity: 1,
      unitPrice: 100,
      costPrice: 50,
      discount: { type: 'FIXED_AMOUNT', value: 500, amount: 500, reason: 'test' },
    });
    expect(r.subtotal).toBe(0);
    expect(r.discount?.amount).toBe(100);
  });

  it('AT_COST line ignores stale catalog cost until synced', () => {
    const floor = getPosLineMinUnitPrice(
      { unitPrice: 11000, costPrice: 11632.2, pricingRule: { scope: 'at_cost' } },
      'AT_COST',
    );
    expect(floor).toBe(11000);
    expect(
      isPosLineBlockedByCatalogCost(
        { unitPrice: 11000, costPrice: 11632.2, subtotal: 11000, quantity: 1, pricingRule: { scope: 'at_cost' } },
        'AT_COST',
      ),
    ).toBe(false);
  });

  it('walk-in write-down floor: 3000 and 2999.99 allowed, 2999.98 blocked', () => {
    const floorLine = { unitPrice: 10000, costPrice: 3000, subtotal: 10000, quantity: 1 };
    expect(isPosLineBlockedByCatalogCost(floorLine)).toBe(false);
    expect(
      isPosLineBlockedByCatalogCost({ unitPrice: 3000, costPrice: 3000, subtotal: 3000, quantity: 1 }),
    ).toBe(false);
    expect(
      isPosLineBlockedByCatalogCost({ unitPrice: 2999.99, costPrice: 3000, subtotal: 2999.99, quantity: 1 }),
    ).toBe(false);
    expect(
      isPosLineBlockedByCatalogCost({ unitPrice: 2999.98, costPrice: 3000, subtotal: 2999.98, quantity: 1 }),
    ).toBe(true);
  });

  it('detects below-cost unit and discounted line', () => {
    expect(isPosUnitPriceBelowCatalogCost(500, 1000)).toBe(true);
    expect(isPosLineRevenueBelowCatalogCost(900, 1, 1000)).toBe(true);
    expect(
      isPosLineBlockedByCatalogCost({
        unitPrice: 1200,
        subtotal: 900,
        quantity: 1,
        costPrice: 1000,
      }),
    ).toBe(true);
  });

  it('computes line marginPct from net revenue after line discount (not gross unitPrice)', () => {
    const atBreakEven = recalcPosCartLineFields({
      quantity: 1,
      unitPrice: 42000,
      costPrice: 28000,
      discount: { type: 'FIXED_AMOUNT', value: 14000, amount: 14000, reason: 'promo' },
    });
    expect(atBreakEven.subtotal).toBe(28000);
    expect(atBreakEven.marginPct).toBeCloseTo(0, 4);

    const noDiscount = recalcPosCartLineFields({
      quantity: 1,
      unitPrice: 42000,
      costPrice: 28000,
    });
    expect(noDiscount.marginPct).toBeCloseTo(33.3333, 3);
  });

  it('computes revenue-weighted cart margin (never unweighted average of percentages)', () => {
    // 1,000,000 @ 5% margin (cost 950,000) + 1,000 @ 90% margin (cost 100)
    // True margin = (1,001,000 - 950,100) / 1,001,000 = 5.0849% (NOT (5+90)/2 = 47.5%)
    const weighted = computePosCartMarginPct(
      [
        { quantity: 1, costPrice: 950000, subtotal: 1000000 },
        { quantity: 1, costPrice: 100, subtotal: 1000 },
      ],
      1001000,
    );
    expect(weighted).toBeCloseTo(5.0849, 3);

    // Cart discount lowers net revenue and cart margin: 42,000 - 2,000 = 40,000 vs cost 28,000 -> 30.0%
    const withCartDiscount = computePosCartMarginPct(
      [{ quantity: 1, costPrice: 28000, subtotal: 42000 }],
      40000,
    );
    expect(withCartDiscount).toBeCloseTo(30.0, 4);
  });
});
