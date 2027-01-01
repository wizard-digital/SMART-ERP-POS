import { jest, describe, it, expect } from '@jest/globals';
import type { Pool } from 'pg';
import {
  getSellingUnit,
  loadSellingUomContext,
  priceSellingUnit,
  sellingUnitBaseQuantity,
} from './sellingUomPricing.js';
import type { ResolvedPrice } from './pricingEngineService.js';

const base: ResolvedPrice = {
  finalPrice: 3000,
  basePrice: 3000,
  discount: 0,
  appliedRule: { ruleId: null, ruleName: null, ruleType: null, ruleValue: null, scope: 'base' },
};

function db() {
  const query = jest.fn(async (sql: string) => {
    if (sql.includes('FROM products p')) {
      return { rows: [{ id: 'p1', base_uom_id: 'pc', selling_price: '3000.00' }] };
    }
    if (sql.includes('FROM product_uoms pu')) {
      return {
        rows: [
          { id: 'r1', product_id: 'p1', uom_id: 'pc', conversion_factor: '1', is_default: true, price_override: null },
          { id: 'r2', product_id: 'p1', uom_id: 'pkt', conversion_factor: '10', is_default: false, price_override: '0' },
          { id: 'r3', product_id: 'p1', uom_id: 'box', conversion_factor: '20', is_default: false, price_override: '55000' },
        ],
      };
    }
    if (sql.includes('FROM item_uom_conversions')) {
      return {
                rows: [
                  { item_id: 'p1', from_uom_id: 'carton', to_uom_id: 'pc', factor: '40', is_canonical: true },
                  { item_id: 'p1', from_uom_id: 'box', to_uom_id: 'pc', factor: '100', is_canonical: true },
                  { item_id: 'p1', from_uom_id: 'pkt', to_uom_id: 'pc', factor: '10', is_canonical: true },
                ],
      };
    }
    throw new Error(`Unexpected query: ${sql}`);
  });
  return { query, pool: { query } as unknown as Pool };
}

describe('selling unit pricing', () => {
  it('resolves each unit of the same product independently', async () => {
    const { pool, query } = db();
    const ctx = await loadSellingUomContext(pool, ['p1', 'p1']);
    expect(query).toHaveBeenCalledTimes(3);

    const prices = [null, 'pkt', 'box', 'r3', 'carton'].map((id) => {
      const unit = getSellingUnit(ctx, 'p1', id)!;
      return priceSellingUnit(unit, base, id);
    });
    expect(prices.map((p) => [p.conversionFactor, p.price, p.priceIsOverridden])).toEqual([
      [1, 3000, false],
      [10, 30000, false],
      [20, 55000, true],
      [20, 55000, true],
      [40, 120000, false],
    ]);
    expect(sellingUnitBaseQuantity(3, 20)).toBe(60);
  });

  it('uses the posted sale snapshot and rejects unknown units', async () => {
    const ctx = await loadSellingUomContext(db().pool, ['p1']);
    const unit = getSellingUnit(ctx, 'p1', 'box', { sellingUomId: 'box', conversionFactor: 20 })!;
    expect(priceSellingUnit(unit, base).price).toBe(55000);
    expect(getSellingUnit(ctx, 'p1', 'missing')).toBeNull();
  });

  it('lets an explicit list UoM price win over calculated conversion', async () => {
    const ctx = await loadSellingUomContext(db().pool, ['p1']);
    const unit = getSellingUnit(ctx, 'p1', 'pkt')!;
    const engine: ResolvedPrice = {
      ...base,
      finalPrice: 2400,
      basePrice: 2400,
      appliedRule: { ruleId: 'list', ruleName: 'Wholesale', ruleType: 'fixed', ruleValue: 2400, scope: 'price_list' },
      priceSource: 'explicit',
    };
    const priced = priceSellingUnit(unit, engine, 'pkt', { uomPrice: 22000, basePrice: 2400 });
    expect(priced.price).toBe(22000);
    expect(priced.priceSource).toBe('explicit');
  });

  it('calculates a missing list UoM price from the list base and factor', async () => {
    const ctx = await loadSellingUomContext(db().pool, ['p1']);
    const unit = getSellingUnit(ctx, 'p1', 'pkt')!;
    const engine: ResolvedPrice = {
      ...base,
      finalPrice: 2400,
      basePrice: 2400,
      appliedRule: { ruleId: 'list', ruleName: 'Wholesale', ruleType: 'fixed', ruleValue: 2400, scope: 'price_list' },
      priceSource: 'explicit',
    };
    const priced = priceSellingUnit(unit, engine, 'pkt', { basePrice: 2400 });
    expect(priced.price).toBe(24000);
    expect(priced.priceSource).toBe('calculated');
  });
});
