/**
 * Automatic price-list calculation from Inventory retail.
 * Explicit list mappings stay outside this helper and always win.
 */

import Decimal from 'decimal.js';
import { Money } from '../../utils/money.js';

export type PriceListDefaultMethod = 'NONE' | 'DISCOUNT_PERCENT';
export type PriceListRoundingPolicy = 'HALF_UP' | 'UP' | 'DOWN' | 'HALF_EVEN';

export function normalisePriceListDefaultMethod(value: unknown): PriceListDefaultMethod {
  return value === 'DISCOUNT_PERCENT' ? 'DISCOUNT_PERCENT' : 'NONE';
}

export function normalisePriceListRoundingPolicy(value: unknown): PriceListRoundingPolicy {
  if (value === 'UP' || value === 'DOWN' || value === 'HALF_EVEN') return value;
  return 'HALF_UP';
}

/** Discount percent is stored and applied at 2 decimal places, from 0 to 99.99. */
export function isValidPriceListDiscountPercent(percent: unknown): percent is number {
  if (typeof percent !== 'number' || !Number.isFinite(percent) || percent < 0 || percent > 99.99) {
    return false;
  }
  const text = percent.toString();
  const fraction = text.includes('.') ? text.split('.')[1] ?? '' : '';
  return fraction.length <= 2;
}

export function roundPriceListAmount(
  value: string | number | Decimal,
  policy: PriceListRoundingPolicy,
): number {
  switch (policy) {
    case 'UP':
      return Money.toNumber(Money.roundUp(value));
    case 'DOWN':
      return Money.toNumber(Money.roundDown(value));
    case 'HALF_EVEN':
      return Money.toNumber(Money.roundBankers(value));
    default:
      return Money.toNumber(Money.round(value));
  }
}

export function applyPriceListDefaultRule(input: {
  retailPrice: number;
  method: PriceListDefaultMethod;
  adjustmentValue: number | null;
  roundingPolicy: PriceListRoundingPolicy;
}): number | null {
  if (input.method !== 'DISCOUNT_PERCENT') return null;
  const percent = Number(input.adjustmentValue);
  if (!isValidPriceListDiscountPercent(percent)) return null;
  if (!Number.isFinite(input.retailPrice) || input.retailPrice < 0) return null;

  const discounted = new Decimal(input.retailPrice).times(
    new Decimal(1).minus(new Decimal(percent).dividedBy(100)),
  );
  return roundPriceListAmount(discounted, input.roundingPolicy);
}
