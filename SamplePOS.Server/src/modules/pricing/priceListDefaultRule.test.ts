import { describe, expect, it } from '@jest/globals';
import { Money } from '../../utils/money.js';
import {
  applyPriceListDefaultRule,
  isValidPriceListDiscountPercent,
  roundPriceListAmount,
} from './priceListDefaultRule.js';

describe('price list default rule', () => {
  it('returns null when the list has no automatic rule', () => {
    expect(applyPriceListDefaultRule({
      retailPrice: 4000,
      method: 'NONE',
      adjustmentValue: 10,
      roundingPolicy: 'HALF_UP',
    })).toBeNull();
  });

  it('discounts Inventory retail without using a customer-group cascade', () => {
    expect(applyPriceListDefaultRule({
      retailPrice: 4000,
      method: 'DISCOUNT_PERCENT',
      adjustmentValue: 10,
      roundingPolicy: 'HALF_UP',
    })).toBe(3600);
  });

  it('rejects an invalid discount percent', () => {
    expect(isValidPriceListDiscountPercent(10.5)).toBe(true);
    expect(isValidPriceListDiscountPercent(99.99)).toBe(true);
    expect(isValidPriceListDiscountPercent(10.001)).toBe(false);
    expect(isValidPriceListDiscountPercent(100)).toBe(false);
    expect(applyPriceListDefaultRule({
      retailPrice: 4000,
      method: 'DISCOUNT_PERCENT',
      adjustmentValue: 100,
      roundingPolicy: 'HALF_UP',
    })).toBeNull();
    expect(applyPriceListDefaultRule({
      retailPrice: 4000,
      method: 'DISCOUNT_PERCENT',
      adjustmentValue: 10.001,
      roundingPolicy: 'HALF_UP',
    })).toBeNull();
  });

  it('applies the configured rounding policy to automatic list prices', () => {
    expect(applyPriceListDefaultRule({
      retailPrice: 3333,
      method: 'DISCOUNT_PERCENT',
      adjustmentValue: 10.01,
      roundingPolicy: 'HALF_UP',
    })).toBe(2999.37);
    expect(applyPriceListDefaultRule({
      retailPrice: 3333,
      method: 'DISCOUNT_PERCENT',
      adjustmentValue: 10.01,
      roundingPolicy: 'UP',
    })).toBe(2999.37);
    expect(applyPriceListDefaultRule({
      retailPrice: 3333,
      method: 'DISCOUNT_PERCENT',
      adjustmentValue: 10.01,
      roundingPolicy: 'DOWN',
    })).toBe(2999.36);
    expect(applyPriceListDefaultRule({
      retailPrice: 12.25,
      method: 'DISCOUNT_PERCENT',
      adjustmentValue: 10,
      roundingPolicy: 'HALF_EVEN',
    })).toBe(11.02);
    expect(applyPriceListDefaultRule({
      retailPrice: 15,
      method: 'DISCOUNT_PERCENT',
      adjustmentValue: 10.5,
      roundingPolicy: 'HALF_UP',
    })).toBe(13.43);
    expect(applyPriceListDefaultRule({
      retailPrice: 15,
      method: 'DISCOUNT_PERCENT',
      adjustmentValue: 10.5,
      roundingPolicy: 'HALF_EVEN',
    })).toBe(13.42);
  });

  it('rounds automatic list prices with the Money currency SSOT', () => {
    expect(Money.getCurrency().decimalPlaces).toBe(2);
    expect(roundPriceListAmount(13.425, 'HALF_UP')).toBe(Money.toNumber(Money.round(13.425)));
    expect(roundPriceListAmount(13.425, 'UP')).toBe(Money.toNumber(Money.roundUp(13.425)));
    expect(roundPriceListAmount(13.425, 'DOWN')).toBe(Money.toNumber(Money.roundDown(13.425)));
    expect(roundPriceListAmount(13.425, 'HALF_EVEN')).toBe(Money.toNumber(Money.roundBankers(13.425)));
    expect(roundPriceListAmount(11.025, 'HALF_UP')).toBe(11.03);
    expect(roundPriceListAmount(11.021, 'UP')).toBe(11.03);
    expect(roundPriceListAmount(11.029, 'DOWN')).toBe(11.02);
    expect(roundPriceListAmount(11.025, 'HALF_EVEN')).toBe(11.02);
    expect(roundPriceListAmount(11.035, 'HALF_EVEN')).toBe(11.04);
  });
});
