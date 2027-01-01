import { describe, expect, it } from 'vitest';
import {
  documentEnginePricingGate,
  documentEnginePricingKey,
  requireBulkPriceResults,
  unitPriceFromEngineResult,
} from '../utils/documentEnginePricing';
import type { BulkPriceResult } from '../types/pricing';

const wholesale: BulkPriceResult = {
  productId: 'abchlor',
  quantity: 1,
  finalPrice: 3000,
  basePrice: 3000,
  discount: 0,
  appliedRule: {
    ruleId: 'wl',
    ruleName: 'Wholesale',
    ruleType: 'fixed',
    ruleValue: 3000,
    scope: 'price_list',
  },
  priceListId: 'wholesale',
  priceSource: 'explicit',
  sellingUom: {
    uomId: 'box',
    conversionFactor: 1000,
    price: 3000000,
    catalogPrice: 3000000,
    computedPrice: 3000000,
    priceIsOverridden: false,
  },
};

describe('document engine pricing', () => {
  it('uses the engine selling UoM price for quotation Box lines', () => {
    expect(
      unitPriceFromEngineResult(
        {
          productId: 'abchlor',
          quantity: 1,
          unitPrice: 400000,
          uomId: 'box',
          availableUoms: [
            { uomId: 'tab', conversionFactor: 1, price: 4000, cost: 0, isDefault: true },
            { uomId: 'box', conversionFactor: 1000, price: 400000, cost: 0 },
          ],
        },
        wholesale,
      ),
    ).toBe(3000000);
  });

  it('changes the pricing key when customer or UoM changes', () => {
    const base = documentEnginePricingKey(
      [{ productId: 'abchlor', quantity: 1, uomId: 'tab' }],
      'gold',
    );
    expect(
      documentEnginePricingKey(
        [{ productId: 'abchlor', quantity: 1, uomId: 'box' }],
        'gold',
      ),
    ).not.toBe(base);
  });

  it('blocks save on the same render that the quotation UoM changes', () => {
    const tabKey = documentEnginePricingKey(
      [{ productId: 'abchlor', quantity: 1, uomId: 'tab' }],
      'gold',
    );
    const boxKey = documentEnginePricingKey(
      [{ productId: 'abchlor', quantity: 1, uomId: 'box' }],
      'gold',
    );
    expect(
      documentEnginePricingGate({
        enabled: true,
        hasProductLines: true,
        requestKey: boxKey,
        settledKey: tabKey,
        failedKey: null,
      }).blocked,
    ).toBe(true);
    expect(
      documentEnginePricingGate({
        enabled: true,
        hasProductLines: true,
        requestKey: boxKey,
        settledKey: boxKey,
        failedKey: null,
      }).blocked,
    ).toBe(false);
  });

  it('blocks save when engine reprice fails or returns an incomplete bulk result', () => {
    const key = documentEnginePricingKey(
      [{ productId: 'abchlor', quantity: 1, uomId: 'tab' }],
      'gold',
    );
    expect(
      documentEnginePricingGate({
        enabled: true,
        hasProductLines: true,
        requestKey: key,
        settledKey: null,
        failedKey: key,
      }).blocked,
    ).toBe(true);
    expect(() => requireBulkPriceResults(2, [wholesale])).toThrow('Could not resolve selling prices');
  });

  it('keeps stored edit-quotation prices until the cashier changes a line', () => {
    const key = documentEnginePricingKey(
      [{ productId: 'abchlor', quantity: 1, uomId: 'tab' }],
      'gold',
    );
    expect(
      documentEnginePricingGate({
        enabled: true,
        hasProductLines: true,
        requestKey: key,
        baselineKey: key,
        settledKey: null,
        failedKey: null,
      }).blocked,
    ).toBe(false);
  });
});
