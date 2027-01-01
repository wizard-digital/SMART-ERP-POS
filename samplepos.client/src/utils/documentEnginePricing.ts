/**
 * Quotations and sales orders: resolve unit prices through the same engine as POS.
 * Customer default price lists apply when the request omits priceListId.
 */

import Decimal from 'decimal.js';
import { pricingApi } from '../api/pricing';
import type { BulkPriceResult } from '../types/pricing';
import { getPosPricingUomId, resolvePosCartSellingPrice, type PosUomPricing } from './posCartLine';

export type EnginePricedLine = {
  productId?: string;
  quantity: number;
  unitPrice: number;
  uomId?: string;
  availableUoms?: Array<PosUomPricing & { conversionFactor: number }>;
};

export function documentEnginePricingKey(
  lines: Array<{ productId?: string; quantity: number; uomId?: string }>,
  customerId?: string | null,
): string {
  return [
    customerId ?? '',
    ...lines
      .filter((line) => line.productId)
      .map((line) => `${line.productId}:${line.uomId ?? ''}:${line.quantity}`),
  ].join('|');
}

export function documentEnginePricingGate(input: {
  enabled: boolean;
  hasProductLines: boolean;
  requestKey: string;
  baselineKey?: string | null;
  settledKey: string | null;
  failedKey: string | null;
}): { pending: boolean; failed: boolean; blocked: boolean; message: string | null } {
  if (!input.enabled || !input.hasProductLines) {
    return { pending: false, failed: false, blocked: false, message: null };
  }
  if (input.baselineKey != null && input.requestKey === input.baselineKey) {
    return { pending: false, failed: false, blocked: false, message: null };
  }
  if (input.failedKey === input.requestKey) {
    return {
      pending: false,
      failed: true,
      blocked: true,
      message: 'Selling prices could not be confirmed. Change a line and retry before saving.',
    };
  }
  if (input.settledKey !== input.requestKey) {
    return { pending: true, failed: false, blocked: true, message: 'Updating prices…' };
  }
  return { pending: false, failed: false, blocked: false, message: null };
}

export function requireBulkPriceResults(
  expectedCount: number,
  resolved: BulkPriceResult[],
): BulkPriceResult[] {
  if (resolved.length !== expectedCount || resolved.some((row) => !row)) {
    throw new Error('Could not resolve selling prices');
  }
  return resolved;
}

export function unitPriceFromEngineResult(
  line: EnginePricedLine,
  price: BulkPriceResult,
): number {
  const selected =
    line.availableUoms?.find((uom) => uom.uomId === line.uomId) ||
    line.availableUoms?.find((uom) => uom.isDefault) ||
    line.availableUoms?.[0];
  const factor = Number(selected?.conversionFactor) || 1;
  const isAtCost = price.appliedRule.scope === 'at_cost' || price.priceSource === 'at_cost';
  if (isAtCost) {
    return new Decimal(price.finalPrice).times(factor).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
  }
  if (line.availableUoms && line.availableUoms.length > 0) {
    return resolvePosCartSellingPrice(line.availableUoms, line.uomId, price).price;
  }
  return new Decimal(price.finalPrice).times(factor).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
}

export async function applyDocumentEnginePrices<T extends EnginePricedLine>(
  lines: T[],
  customerId?: string | null,
): Promise<T[]> {
  const indexed = lines
    .map((line, index) => ({ line, index }))
    .filter((row) => row.line.productId);
  if (indexed.length === 0) return lines;

  const resolved = requireBulkPriceResults(
    indexed.length,
    await pricingApi.calculateBulkPrices(
      indexed.map(({ line }) => {
        const selected =
          line.availableUoms?.find((uom) => uom.uomId === line.uomId) ||
          line.availableUoms?.find((uom) => uom.isDefault);
        const factor = Number(selected?.conversionFactor) || 1;
        return {
          productId: line.productId as string,
          quantity: line.quantity,
          baseQuantity: line.quantity * factor,
          uomId: getPosPricingUomId(line.uomId),
        };
      }),
      customerId || undefined,
    ),
  );

  const next = lines.map((line) => ({ ...line }));
  indexed.forEach((row, resultIndex) => {
    const price = resolved[resultIndex];
    if (!price) {
      throw new Error('Could not resolve selling prices');
    }
    next[row.index] = {
      ...next[row.index],
      unitPrice: unitPriceFromEngineResult(row.line, price),
    };
  });
  return next;
}
