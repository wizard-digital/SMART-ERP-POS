/** POS cart line: unit price edits, subtotals, and catalog-cost validation hints. */

import Decimal from 'decimal.js';
import type { DiscountType } from '@shared/zod/discount';
import {
  normalizeUomOverride,
  resolveSellingUomPrice,
  resolveUomValue,
  type SellingUomPrice,
} from '@shared/utils/uom-pricing';

export interface PosUomPricing {
  uomId: string;
  conversionFactor: number;
  price: number;
  cost: number;
  isDefault?: boolean;
  priceIsOverridden?: boolean;
  computedPrice?: number;
}

/** Normalize catalog and cart units. Zero or blank values mean automatic conversion. */
export function normalizePosUomPricing<T extends PosUomPricing>(
  uom: T,
  basePrice?: number,
  baseCost?: number,
): T {
  const hasPrice = normalizeUomOverride(uom.price) !== null;
  const hasCost = normalizeUomOverride(uom.cost) !== null;
  const staleOverride = !!uom.priceIsOverridden && !hasPrice;
  if (hasPrice && hasCost) return uom;

  let nextPrice = uom.price;
  if (!hasPrice) {
    const derived = resolveUomValue(basePrice, uom.conversionFactor);
    nextPrice = derived > 0
      ? derived
      : normalizeUomOverride(uom.computedPrice) ?? derived;
  }
  const nextCost = hasCost ? uom.cost : resolveUomValue(baseCost, uom.conversionFactor);

  if (
    !staleOverride &&
    Number(uom.price) === Number(nextPrice) &&
    Number(uom.cost) === Number(nextCost) &&
    uom.price != null &&
    uom.cost != null
  ) {
    return uom;
  }

  return {
    ...uom,
    price: nextPrice,
    cost: nextCost,
    ...(staleOverride ? { priceIsOverridden: false } : {}),
  };
}

function positiveFactor(value: number): number {
  return normalizeUomOverride(value) ?? 1;
}

interface PosCartPricingLine<U extends PosUomPricing> {
  availableUoms?: U[];
  selectedUomId?: string;
  quantity: number;
  unitPrice: number;
  costPrice: number;
  baseCost?: number;
  unitPriceManuallySet?: boolean;
  discount?: PosCartLineDiscount;
}

/** Repair carts saved before blank unit overrides were treated as automatic conversion. */
export function normalizePosCartLineUoms<U extends PosUomPricing, T extends PosCartPricingLine<U>>(
  item: T,
): T {
  const units = item.availableUoms;
  if (!Array.isArray(units) || units.length === 0) return item;

  const defaultUom = units.find((u) => u.isDefault);
  const reference = units.find((u) => normalizeUomOverride(u.computedPrice) !== null);
  let basePrice = 0;
  if (reference) {
    basePrice = new Decimal(reference.computedPrice!).div(positiveFactor(reference.conversionFactor)).toNumber();
  } else if (defaultUom && normalizeUomOverride(defaultUom.price) !== null) {
    basePrice = new Decimal(defaultUom.price).div(positiveFactor(defaultUom.conversionFactor)).toNumber();
  }

  let baseCost = normalizeUomOverride(item.baseCost) ?? 0;
  if (!baseCost && defaultUom && normalizeUomOverride(defaultUom.cost) !== null) {
    baseCost = new Decimal(defaultUom.cost).div(positiveFactor(defaultUom.conversionFactor)).toNumber();
  }

  const normalized = units.map((u) => {
    const useComputed = normalizeUomOverride(u.computedPrice) !== null;
    return normalizePosUomPricing(u, useComputed ? 0 : basePrice, baseCost);
  });
  if (normalized.every((u, i) => u === units[i])) return item;

  let next: T = { ...item, availableUoms: normalized };
  const selectedIndex = units.findIndex((u) => u.uomId === item.selectedUomId);
  if (selectedIndex < 0) return next;

  const previous = units[selectedIndex];
  const selected = normalized[selectedIndex];
  const repairPrice =
    normalizeUomOverride(previous.price) === null &&
    normalizeUomOverride(item.unitPrice) === null &&
    !item.unitPriceManuallySet &&
    normalizeUomOverride(selected.price) !== null;
  const repairCost =
    normalizeUomOverride(previous.cost) === null &&
    normalizeUomOverride(item.costPrice) === null &&
    normalizeUomOverride(selected.cost) !== null;

  if (repairPrice || repairCost) {
    const unitPrice = repairPrice ? selected.price : item.unitPrice;
    const costPrice = repairCost ? selected.cost : item.costPrice;
    next = {
      ...next,
      costPrice,
      ...recalcPosCartLineFields({
        quantity: item.quantity,
        unitPrice,
        costPrice,
        discount: item.discount,
      }),
    };
  }
  return next;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Synthetic default units are sent as null, which selects the product's base unit. */
export function getPosPricingUomId(selectedUomId: string | undefined): string | null | undefined {
  if (!selectedUomId || selectedUomId.startsWith('default-')) return null;
  return UUID_RE.test(selectedUomId) ? selectedUomId : undefined;
}

/** Use the server's current unit price; fall back to the same rule with cached unit data. */
export function resolvePosCartSellingPrice(
  units: PosUomPricing[] | undefined,
  selectedUomId: string | undefined,
  engine: {
    finalPrice: number;
    basePrice: number;
    appliedRule: { scope: string; ruleType?: string | null; ruleValue?: number | null };
    sellingUom?: SellingUomPrice;
  },
): SellingUomPrice {
  const requested = getPosPricingUomId(selectedUomId);
  if (
    engine.sellingUom &&
    requested !== undefined &&
    engine.sellingUom.uomId === requested
  ) {
    return engine.sellingUom;
  }

  const selected =
    units?.find((u) => u.uomId === selectedUomId) ||
    units?.find((u) => u.isDefault) ||
    units?.[0];
  const override =
    selected?.priceIsOverridden === true
      ? normalizeUomOverride(selected.price)
      : null;
  return resolveSellingUomPrice({
    uomId: requested ?? null,
    conversionFactor: selected?.conversionFactor ?? 1,
    priceOverride: override,
    catalogBasePrice: engine.basePrice,
    engine,
  });
}

/** Update cached cart units with the current server price for the selected unit. */
export function applySellingPriceToPosUoms<T extends PosUomPricing>(
  units: T[] | undefined,
  selectedUomId: string | undefined,
  selling: SellingUomPrice,
): T[] | undefined {
  if (!units || units.length === 0) return units;
  const selected =
    units.find((u) => u.uomId === selectedUomId) ||
    units.find((u) => u.isDefault) ||
    units[0];
  if (
    Number(selected.price) === selling.catalogPrice &&
    Number(selected.conversionFactor) === selling.conversionFactor &&
    !!selected.priceIsOverridden === selling.priceIsOverridden &&
    Number(selected.computedPrice) === selling.computedPrice
  ) {
    return units;
  }
  return units.map((u) =>
    u === selected
      ? {
          ...u,
          price: selling.catalogPrice,
          conversionFactor: selling.conversionFactor,
          priceIsOverridden: selling.priceIsOverridden,
          computedPrice: selling.computedPrice,
        }
      : u,
  );
}

const TOLERANCE = new Decimal('0.01');

export interface PosCartLineDiscount {
  type: DiscountType;
  value: number;
  amount: number;
  reason: string;
}

export interface PosCartLineRecalcInput {
  quantity: number;
  unitPrice: number;
  costPrice: number;
  discount?: PosCartLineDiscount;
}

export function normalizePosUnitPrice(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return new Decimal(value).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
}

/** Recompute subtotal (after line discount), margin %, and cap discount to gross line. */
export function recalcPosCartLineFields(input: PosCartLineRecalcInput): {
  quantity: number;
  unitPrice: number;
  subtotal: number;
  marginPct: number;
  discount?: PosCartLineDiscount;
} {
  const quantity = input.quantity;
  const unitPrice = normalizePosUnitPrice(input.unitPrice);
  const gross = new Decimal(quantity).times(unitPrice);
  let discount = input.discount;
  let subtotal = gross.toNumber();

  if (discount && discount.amount > 0) {
    const grossNum = gross.toNumber();
    const cappedAmount = Math.min(discount.amount, grossNum);
    if (cappedAmount < discount.amount) {
      discount = { ...discount, amount: cappedAmount };
    }
    subtotal = gross.minus(discount.amount).toNumber();
  }

  const costTotal = new Decimal(quantity).times(input.costPrice);
  const netRevenue = new Decimal(subtotal);
  const marginPct =
    input.costPrice > 0 && quantity > 0
      ? netRevenue.greaterThan(0)
        ? netRevenue.minus(costTotal).dividedBy(netRevenue).times(100).toNumber()
        : -100
      : 0;

  return { quantity, unitPrice, subtotal, marginPct, discount };
}

/**
 * Revenue-weighted cart margin % across all lines (accounting for line & cart discounts).
 * Never averages raw line percentages (which distorts margin when line subtotals differ).
 */
export function computePosCartMarginPct(
  items: ReadonlyArray<{ quantity: number; costPrice: number; subtotal: number }>,
  subtotalAfterDiscount: number,
): number {
  if (items.length === 0) return 0;
  const revenue = new Decimal(subtotalAfterDiscount);
  if (revenue.lessThanOrEqualTo(0)) return 0;

  let totalCost = new Decimal(0);
  let hasCostedItem = false;
  for (const item of items) {
    if (item.costPrice > 0 && item.quantity > 0) {
      hasCostedItem = true;
      totalCost = totalCost.plus(new Decimal(item.costPrice).times(item.quantity));
    }
  }
  if (!hasCostedItem) return 0;
  return revenue.minus(totalCost).dividedBy(revenue).times(100).toNumber();
}

export function isPosAtCostLine(
  item: { pricingRule?: { scope?: string } },
  customerPricingMode?: string | null,
): boolean {
  return customerPricingMode === 'AT_COST' || item.pricingRule?.scope === 'at_cost';
}

/**
 * Floor for client validation — must match server FEFO allocated carrying
 * (lot write-down lowers this; catalog product cost_price is not the till floor).
 */
export function getPosLineMinUnitPrice(
  item: { unitPrice: number; costPrice: number; pricingRule?: { scope?: string } },
  customerPricingMode?: string | null,
): number {
  if (isPosAtCostLine(item, customerPricingMode)) {
    const synced =
      item.costPrice > 0 &&
      Math.abs(item.costPrice - item.unitPrice) <= 0.02;
    return synced ? item.costPrice : item.unitPrice;
  }
  return item.costPrice;
}

/** Client hint: unit price below catalog/UoM cost (server uses FEFO layers). */
export function isPosUnitPriceBelowCatalogCost(unitPrice: number, costPrice: number): boolean {
  if (costPrice <= 0) return false;
  return new Decimal(unitPrice).plus(TOLERANCE).lessThan(costPrice);
}

export function isPosUnitPriceBelowMin(
  unitPrice: number,
  item: { unitPrice: number; costPrice: number; pricingRule?: { scope?: string } },
  customerPricingMode?: string | null,
): boolean {
  const floor = getPosLineMinUnitPrice(item, customerPricingMode);
  return isPosUnitPriceBelowCatalogCost(unitPrice, floor);
}

/** Client hint: line revenue after discount below catalog cost × qty. */
export function isPosLineRevenueBelowCatalogCost(
  subtotal: number,
  quantity: number,
  costPrice: number,
): boolean {
  if (costPrice <= 0 || quantity <= 0) return false;
  const lineCost = new Decimal(quantity).times(costPrice);
  return new Decimal(subtotal).plus(TOLERANCE).lessThan(lineCost);
}

export function isPosLineBlockedByCatalogCost(
  item: {
    unitPrice: number;
    subtotal: number;
    quantity: number;
    costPrice: number;
    pricingRule?: { scope?: string };
  },
  customerPricingMode?: string | null,
): boolean {
  const floor = getPosLineMinUnitPrice(item, customerPricingMode);
  return (
    isPosUnitPriceBelowCatalogCost(item.unitPrice, floor) ||
    isPosLineRevenueBelowCatalogCost(item.subtotal, item.quantity, floor)
  );
}
