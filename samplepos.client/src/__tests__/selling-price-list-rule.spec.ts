import { describe, expect, it } from 'vitest';
import {
  sellingPriceListDiscountPercent,
  sellingPriceListRoundingExplanation,
} from '../utils/sellingPriceListRule';

describe('selling price list rule form', () => {
  it('accepts a discount percent with at most 2 decimal places', () => {
    expect(sellingPriceListDiscountPercent('10')).toBe(10);
    expect(sellingPriceListDiscountPercent('10.5')).toBe(10.5);
    expect(sellingPriceListDiscountPercent('10.50')).toBe(10.5);
    expect(sellingPriceListDiscountPercent('99.99')).toBe(99.99);
  });

  it('rejects blank, oversized, or over-precise discount percents', () => {
    expect(sellingPriceListDiscountPercent('')).toBeNull();
    expect(sellingPriceListDiscountPercent('100')).toBeNull();
    expect(sellingPriceListDiscountPercent('10.001')).toBeNull();
    expect(sellingPriceListDiscountPercent('-1')).toBeNull();
  });

  it('explains each rounding policy at currency precision', () => {
    expect(sellingPriceListRoundingExplanation('HALF_UP')).toMatch(/2 decimal places/);
    expect(sellingPriceListRoundingExplanation('UP')).toMatch(/Always rounds the automatic price up/);
    expect(sellingPriceListRoundingExplanation('DOWN')).toMatch(/Always rounds the automatic price down/);
    expect(sellingPriceListRoundingExplanation('HALF_EVEN')).toMatch(/even digit/);
  });
});
