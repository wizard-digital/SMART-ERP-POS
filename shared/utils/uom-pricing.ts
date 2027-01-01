import Decimal from 'decimal.js';
import type {
  ComputeUomPricesInput,
  ComputeUomPricesResult,
  UomPriceRow,
  RoundingMode,
} from '../types/muom.js';

// Map friendly rounding names to Decimal.js rounding constants
// Note: use numeric constants directly to avoid relying on Decimal namespace typing
const roundingMap: Record<RoundingMode, number> = {
  ROUND_HALF_UP: 4,
  ROUND_HALF_DOWN: 5,
  ROUND_HALF_EVEN: 6,
  ROUND_UP: 0,
  ROUND_DOWN: 1,
};

/**
 * Compute MUoM-derived unit costs and selling prices from a base-unit cost.
 *
 * Conventions:
 * - Each factor is the number of base units represented by the display UoM.
 *   Example: base TABLET, PACKET factor 12 => packetCost = baseCost * 12.
 * - Selling price = unitCost * (priceMultiplierOverride ?? defaultMultiplier).
 * - If a priceOverride is provided, it takes precedence and usedMultiplier is reported as 1.
 * - Values are rounded to currencyDecimals with roundingMode (UGX default: 0 decimals, HALF_UP).
 */
export function computeUomPrices(input: ComputeUomPricesInput): ComputeUomPricesResult {
  const defaultMultiplier = new Decimal(input.defaultMultiplier ?? 1.2); // 20% markup default
  const currencyDecimals = input.currencyDecimals ?? 0; // UGX: no fractional digits
  const roundingMode = roundingMap[input.roundingMode ?? 'ROUND_HALF_UP'];

  Decimal.set({ rounding: roundingMode });

  const baseCost = new Decimal(input.baseCost);

  if (!baseCost.isFinite()) {
    throw new Error(`Invalid base cost: ${input.baseCost}`);
  }

  const rows: UomPriceRow[] = input.units.map((u) => {
    const factor = new Decimal(u.factor ?? 1);
    if (!factor.isFinite() || factor.lte(0)) {
      throw new Error(`Invalid MUoM factor for ${u.name ?? u.uomId ?? 'uom'}: ${u.factor}`);
    }

    // Cost: use override if provided, otherwise derive from base
    const costOverride = normalizeUomOverride(u.costOverride);
    const priceOverride = normalizeUomOverride(u.priceOverride);
    const unitCost = costOverride !== null
      ? new Decimal(costOverride)
      : baseCost.times(factor);

    // Price: use override or multiplier
    let sellingPrice: Decimal;
    let usedMultiplier = new Decimal(1);

    if (priceOverride !== null) {
      sellingPrice = new Decimal(priceOverride);
    } else {
      const multiplier = new Decimal(u.priceMultiplierOverride ?? defaultMultiplier);
      sellingPrice = unitCost.times(multiplier);
      usedMultiplier = multiplier;
    }

    const unitCostRounded = unitCost.toDecimalPlaces(currencyDecimals);
    const sellingPriceRounded = sellingPrice.toDecimalPlaces(currencyDecimals);

    return {
      uomId: u.uomId,
      name: u.name,
      factor: factor.toNumber(),
      unitCost: unitCostRounded.toNumber(),
      sellingPrice: sellingPriceRounded.toNumber(),
      usedMultiplier: usedMultiplier.toNumber(),
    };
  });

  return {
    baseUomName: input.baseUomName,
    baseCost: baseCost.toDecimalPlaces(currencyDecimals).toNumber(),
    rows,
  };
}

type UomValue = number | string | null | undefined;

/** Only a positive, explicitly entered override replaces automatic unit conversion. */
export function normalizeUomOverride(value: UomValue): number | null {
  if (value === undefined || value === null || `${value}`.trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Effective cost or selling price for one selected unit. */
export function resolveUomValue(
  baseValue: UomValue,
  factor: UomValue = 1,
  override?: UomValue,
): number {
  const explicit = normalizeUomOverride(override);
  if (explicit !== null) return explicit;
  const base = Number(baseValue ?? 0);
  const f = Number(factor ?? 1);
  if (!Number.isFinite(base)) return 0;
  const safeFactor = Number.isFinite(f) && f > 0 ? f : 1;
  return new Decimal(base).times(safeFactor).toNumber();
}

export interface SellingUomPrice {
  /** Requested unit identifier, echoed so the cart can match the response to its line. */
  uomId: string | null;
  conversionFactor: number;
  /** Final price for one selling unit after pricing rules. */
  price: number;
  /** Configured catalog price for one selling unit, before customer pricing rules. */
  catalogPrice: number;
  /** Automatic catalog price: base selling price × conversion factor. */
  computedPrice: number;
  priceIsOverridden: boolean;
  priceSource?: 'retail' | 'explicit' | 'calculated' | 'list_rule' | 'fallback' | 'at_cost';
}

function roundSellingPrice(value: Decimal): number {
  return value.toDecimalPlaces(2, 4).toNumber();
}

function roundListRulePrice(
  value: Decimal,
  policy?: 'HALF_UP' | 'UP' | 'DOWN' | 'HALF_EVEN' | null,
): number {
  const mode = policy === 'UP' ? 0 : policy === 'DOWN' ? 1 : policy === 'HALF_EVEN' ? 6 : 4;
  return value.toDecimalPlaces(2, mode).toNumber();
}

/**
 * Single selling-price rule for POS preview, sale posting, and offline fallback.
 * AT_COST and explicit tier/fixed rules retain their own prices.
 * Percentage adjustments apply to the selected unit's catalog price.
 */
export function resolveSellingUomPrice(input: {
  uomId?: string | null;
  conversionFactor: UomValue;
  priceOverride?: UomValue;
  catalogBasePrice: UomValue;
  engine: {
    finalPrice: number;
    appliedRule: {
      scope: string;
      ruleType?: string | null;
      ruleValue?: number | null;
    };
    priceSource?: 'retail' | 'explicit' | 'calculated' | 'list_rule' | 'fallback' | 'at_cost';
    listRoundingPolicy?: 'HALF_UP' | 'UP' | 'DOWN' | 'HALF_EVEN' | null;
  };
  /** Independent list price for the selected UoM. Wins over calculated conversion. */
  listUomPrice?: number | null;
  /** Independent list price for the reference/base UoM. */
  listBasePrice?: number | null;
}): SellingUomPrice {
  const factor = normalizeUomOverride(input.conversionFactor) ?? 1;
  const override = normalizeUomOverride(input.priceOverride);
  const computedPrice = roundSellingPrice(
    new Decimal(resolveUomValue(input.catalogBasePrice, factor)),
  );
  const catalogPrice = roundSellingPrice(
    new Decimal(resolveUomValue(input.catalogBasePrice, factor, override)),
  );
  const rule = input.engine.appliedRule;
  let price = new Decimal(input.engine.finalPrice).times(factor);
  const listUomPrice = normalizeUomOverride(input.listUomPrice);
  const listBasePrice = input.listBasePrice != null && Number.isFinite(Number(input.listBasePrice))
    ? Number(input.listBasePrice)
    : null;

  if (rule.scope === 'at_cost') {
    // At-cost customers always pay the inventory issue cost.
  } else if (listUomPrice !== null) {
    price = new Decimal(listUomPrice);
  } else if (input.engine.priceSource === 'list_rule') {
    const percent = Number(rule.ruleValue);
    const unitRetail = new Decimal(catalogPrice);
    price = Number.isFinite(percent)
      ? new Decimal(roundListRulePrice(
        unitRetail.times(new Decimal(1).minus(new Decimal(percent).dividedBy(100))),
        input.engine.listRoundingPolicy,
      ))
      : unitRetail;
  } else if (listBasePrice !== null && input.engine.priceSource !== 'fallback') {
    price = new Decimal(listBasePrice).times(factor);
  } else if (rule.scope === 'price_list') {
    price = new Decimal(input.engine.finalPrice).times(factor);
  } else if (rule.scope === 'base') {
    price = new Decimal(catalogPrice);
  } else if (override !== null) {
    const value = rule.ruleValue;
    if (rule.scope === 'formula') {
      price = new Decimal(override);
    } else if (
      value != null &&
      Number.isFinite(Number(value)) &&
      (rule.ruleType === 'discount' || rule.ruleType === 'group_discount')
    ) {
      const fraction = rule.scope === 'group_discount'
        ? new Decimal(value)
        : new Decimal(value).dividedBy(100);
      price = new Decimal(override).times(new Decimal(1).minus(fraction));
    } else if (
      value != null &&
      Number.isFinite(Number(value)) &&
      rule.ruleType === 'multiplier'
    ) {
      price = new Decimal(override).times(value);
    }
  }

  const priceSource = listUomPrice !== null
    ? 'explicit'
    : input.engine.priceSource === 'list_rule'
      ? 'list_rule'
      : listBasePrice !== null && input.engine.priceSource !== 'fallback'
        ? (factor === 1 ? 'explicit' : 'calculated')
        : input.engine.priceSource;

  return {
    uomId: input.uomId ?? null,
    conversionFactor: factor,
    price: roundSellingPrice(price),
    catalogPrice: listUomPrice !== null
      ? roundSellingPrice(new Decimal(listUomPrice))
      : input.engine.priceSource === 'list_rule'
        ? catalogPrice
        : listBasePrice !== null && input.engine.priceSource !== 'fallback'
          ? roundSellingPrice(new Decimal(listBasePrice).times(factor))
          : catalogPrice,
    computedPrice,
    priceIsOverridden: listUomPrice !== null || override !== null,
    ...(priceSource ? { priceSource } : {}),
  };
}

const UOM_NAME_ALIASES: Record<string, string> = {
  TAB: 'TABLET',
  TABS: 'TABLET',
  TABLETS: 'TABLET',
  PK: 'PACK',
  PKT: 'PACKET',
  PACKS: 'PACK',
  PACKETS: 'PACKET',
  PCS: 'EACH',
  PC: 'EACH',
  PIECE: 'EACH',
  PIECES: 'EACH',
  EA: 'EACH',
  EACHES: 'EACH',
  UNIT: 'EACH',
  UNITS: 'EACH',
};

export function canonicalizeUomName(name: string): string {
  const normalized = name.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '');
  return UOM_NAME_ALIASES[normalized] ?? normalized;
}

/**
 * Helper for defining common pack hierarchies using the smallest stock unit as base.
 *
 * Example:
 * makeCartonUoms({ includeHalfCarton: true, boxesPerCarton: 10, piecesPerCarton: 120 })
 * returns factors: PIECE(1), BOX(12), HALF_CARTON(60), CARTON(120)
 */
export function makeCartonUoms(options: {
  includeHalfCarton?: boolean;
  boxesPerCarton?: number; // e.g., 10 boxes in a carton
  piecesPerCarton?: number; // e.g., 120 pieces in a carton
}) {
  const result: { name: string; factor: number }[] = [];
  const piecesPerCarton = options.piecesPerCarton && options.piecesPerCarton > 0
    ? options.piecesPerCarton
    : 1;
  result.push({ name: 'PIECE', factor: 1 });
  if (options.boxesPerCarton && options.boxesPerCarton > 0) {
    result.push({ name: 'BOX', factor: piecesPerCarton / options.boxesPerCarton });
  }
  if (options.includeHalfCarton) {
    result.push({ name: 'HALF_CARTON', factor: piecesPerCarton / 2 });
  }
  result.push({ name: 'CARTON', factor: piecesPerCarton });
  return result;
}
