/**
 * Price-list automatic rule form helpers.
 * Percent is 0–99.99. Rounding applies to the calculated selling price
 * at the tenant currency precision (2 decimal places).
 */

export type PriceListRoundingPolicy = 'HALF_UP' | 'UP' | 'DOWN' | 'HALF_EVEN';

export function sellingPriceListDiscountPercent(raw: string): number | null {
  const text = raw.trim();
  if (!text) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const percent = Number(text);
  if (!Number.isFinite(percent) || percent < 0 || percent > 99.99) return null;
  return percent;
}

export function sellingPriceListRoundingExplanation(
  policy: PriceListRoundingPolicy,
  decimalPlaces = 2,
): string {
  const unit = decimalPlaces === 0 ? 'whole currency units' : `${decimalPlaces} decimal places`;
  switch (policy) {
    case 'UP':
      return `Always rounds the automatic price up to the next value at ${unit}. Example: 11.021 becomes 11.03.`;
    case 'DOWN':
      return `Always rounds the automatic price down at ${unit}. Example: 11.029 becomes 11.02.`;
    case 'HALF_EVEN':
      return `Rounds to the nearest value at ${unit}. An exact half goes to the even digit. Example: 11.025 becomes 11.02, and 11.035 becomes 11.04.`;
    default:
      return `Rounds to the nearest value at ${unit}. An exact half rounds away from zero. Example: 11.025 becomes 11.03.`;
  }
}
