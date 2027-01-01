import { describe, it, expect } from '@jest/globals';
import { resolveSellingUomPrice } from '../../../../shared/utils/uom-pricing.js';
import {
  assertAlternativeListUnitPrice,
  listPricesForSellingUnit,
} from './sellingUomPricing.js';
import type { ResolvedPrice } from './pricingEngineService.js';

const retailEngine: ResolvedPrice = {
  finalPrice: 3000,
  basePrice: 3000,
  discount: 0,
  appliedRule: { ruleId: null, ruleName: null, ruleType: null, ruleValue: null, scope: 'base' },
  priceSource: 'retail',
};

describe('multi-price UoM resolution', () => {
  it('keeps retail UoM conversion when no list prices are supplied', () => {
    const priced = resolveSellingUomPrice({
      conversionFactor: 10,
      catalogBasePrice: 3000,
      engine: retailEngine,
    });
    expect(priced.price).toBe(30000);
  });

  it('does not stack a retail UoM override on an independent list base price', () => {
    const priced = resolveSellingUomPrice({
      conversionFactor: 10,
      priceOverride: 28000,
      catalogBasePrice: 3000,
      listBasePrice: 2400,
      engine: {
        ...retailEngine,
        finalPrice: 2400,
        basePrice: 2400,
        appliedRule: { ruleId: 'wl', ruleName: 'Wholesale', ruleType: 'fixed', ruleValue: 2400, scope: 'price_list' },
        priceSource: 'explicit',
      },
    });
    expect(priced.price).toBe(24000);
    expect(priced.catalogPrice).toBe(24000);
  });

  it('falls back to retail UoM pricing when the list price is missing', () => {
    const priced = resolveSellingUomPrice({
      conversionFactor: 10,
      priceOverride: 28000,
      catalogBasePrice: 3000,
      engine: {
        ...retailEngine,
        priceSource: 'fallback',
        priceListId: 'wl',
        priceWarning: 'Wholesale price is missing; Retail price was used.',
      },
    });
    expect(priced.price).toBe(28000);
  });

  it('does not apply list prices to AT_COST', () => {
    const engine: ResolvedPrice = {
      ...retailEngine,
      finalPrice: 1000,
      appliedRule: { ruleId: null, ruleName: 'AT_COST', ruleType: 'at_cost', ruleValue: null, scope: 'at_cost' },
      priceSource: 'at_cost',
    };
    expect(listPricesForSellingUnit(engine, {
      basePrice: 2400,
      uomPrices: new Map([['pkt', 22000]]),
    }, 'pkt')).toEqual({ uomPrice: null, basePrice: null });
  });

  it('rejects a missing alternative unit price under STRICT', () => {
    expect(() => assertAlternativeListUnitPrice({
      missingPolicy: 'STRICT',
      listName: 'Wholesale',
      engine: { ...retailEngine, priceListId: 'wl', priceSource: 'fallback' },
      listItems: { basePrice: null, uomPrices: new Map() },
      uomId: 'pkt',
    })).toThrow(/Strict missing-price policy/);
  });

  it('applies an automatic list rule to the selected unit catalog price', () => {
    const priced = resolveSellingUomPrice({
      conversionFactor: 10,
      priceOverride: 28000,
      catalogBasePrice: 4000,
      listBasePrice: 3600,
      engine: {
        ...retailEngine,
        finalPrice: 3600,
        basePrice: 4000,
        appliedRule: { ruleId: 'wl', ruleName: 'Wholesale', ruleType: 'discount', ruleValue: 10, scope: 'price_list' },
        priceSource: 'list_rule',
        priceListId: 'wl',
        listRoundingPolicy: 'HALF_UP',
      },
    });
    expect(priced.price).toBe(25200);
    expect(priced.priceSource).toBe('list_rule');
  });

  it('rounds an automatic list-rule unit price with the list policy', () => {
    const priced = resolveSellingUomPrice({
      conversionFactor: 1,
      priceOverride: 3500,
      catalogBasePrice: 45000,
      engine: {
        ...retailEngine,
        finalPrice: 40500,
        basePrice: 45000,
        appliedRule: { ruleId: 'wl', ruleName: 'Wholesale', ruleType: 'discount', ruleValue: 10, scope: 'price_list' },
        priceSource: 'list_rule',
        priceListId: 'wl',
        listRoundingPolicy: 'DOWN',
      },
    });
    expect(priced.price).toBe(3150);
    expect(priced.catalogPrice).toBe(3500);
  });

  it('keeps an automatic list-rule source on the base unit', () => {
    const priced = resolveSellingUomPrice({
      conversionFactor: 1,
      catalogBasePrice: 4000,
      listBasePrice: 3600,
      engine: {
        ...retailEngine,
        finalPrice: 3600,
        basePrice: 4000,
        appliedRule: { ruleId: 'wl', ruleName: 'Wholesale', ruleType: 'discount', ruleValue: 10, scope: 'price_list' },
        priceSource: 'list_rule',
        priceListId: 'wl',
      },
    });
    expect(priced.price).toBe(3600);
    expect(priced.priceSource).toBe('list_rule');
  });

  it('allows STRICT when the list default rule resolved a price', () => {
    expect(() => assertAlternativeListUnitPrice({
      missingPolicy: 'STRICT',
      listName: 'Wholesale',
      engine: { ...retailEngine, priceListId: 'wl', priceSource: 'list_rule', finalPrice: 3600 },
      listItems: { basePrice: null, uomPrices: new Map() },
      uomId: 'pkt',
    })).not.toThrow();
  });

  it('allows STRICT when the selected UoM has an explicit list price', () => {
    expect(() => assertAlternativeListUnitPrice({
      missingPolicy: 'STRICT',
      listName: 'Wholesale',
      engine: { ...retailEngine, priceListId: 'wl', priceSource: 'calculated' },
      listItems: { basePrice: null, uomPrices: new Map([['pkt', 22000]]) },
      uomId: 'pkt',
    })).not.toThrow();
  });
});
