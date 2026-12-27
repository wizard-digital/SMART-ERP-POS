/**
 * PO line quantity/cost — PricingEngine SSOT with commercial UX.
 *
 * Rules:
 * 1. Either unit cost or line total may lead while editing.
 * 2. When line total is entered, that 2dp total is preserved; unit cost gets
 *    the minimum decimals (2–6) needed so PE(qty×unit) equals that total.
 *    Never overwrite the user's total (e.g. 7000 → 7000.08 is forbidden).
 * 3. When unit cost is entered at 2dp, line total = PE(qty×unit).
 * 4. Prefer 2dp unit cost whenever it already matches; only use more decimals
 *    when required for an exact line total.
 */
import Decimal from 'decimal.js';
import { PricingEngine } from './pricingEngine.js';
import { canonicalizeEntryUomLabel } from './entryUomSsot.js';

export const PO_UNIT_COST_MIN_DP = 2;
export const PO_UNIT_COST_MAX_DP = 6;

/** Inventory base qty precision (matches NUMERIC(15,4) stock columns). */
export const INVENTORY_BASE_QTY_DP = 4;

/**
 * Display qty × conversion factor → base inventory qty (SSOT).
 * Uses Decimal; rounds HALF_UP to inventory base precision — no float drift.
 */
export function poLineBaseQuantity(
  quantity: number | string,
  conversionFactor: number | string = 1,
): number {
  const q = new Decimal(quantity || 0);
  const f = new Decimal(conversionFactor || 1);
  if (!f.isFinite() || f.lte(0)) {
    return q.toDecimalPlaces(INVENTORY_BASE_QTY_DP, Decimal.ROUND_HALF_UP).toNumber();
  }
  return q
    .times(f)
    .toDecimalPlaces(INVENTORY_BASE_QTY_DP, Decimal.ROUND_HALF_UP)
    .toNumber();
}

/** Base inventory qty → display qty in selected order UoM (precise Decimal). */
export function displayQtyFromBase(
  baseQty: number | string,
  conversionFactor: number | string = 1,
): string {
  const f = new Decimal(conversionFactor || 1);
  if (!f.isFinite() || f.lte(0)) {
    return new Decimal(baseQty || 0)
      .toDecimalPlaces(INVENTORY_BASE_QTY_DP, Decimal.ROUND_HALF_UP)
      .toFixed();
  }
  const display = new Decimal(baseQty || 0).div(f);
  const rounded = display.toDecimalPlaces(6, Decimal.ROUND_HALF_UP);
  if (rounded.isInteger()) return rounded.toFixed(0);
  return rounded.toFixed(6).replace(/\.?0+$/, '');
}

/** Normalize conversion factor for persistence (never 0 / NaN / invalid). */
export function normalizeConversionFactor(factor: number | string | null | undefined): string {
  try {
    const f = new Decimal(factor == null || factor === '' ? 1 : factor);
    if (!f.isFinite() || f.lte(0)) return '1';
    return f.toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toFixed();
  } catch {
    return '1';
  }
}

/** Format entry qty with optional UoM label: "2 BOX". */
export function formatQtyWithUom(
  qty: number | string,
  uomName?: string | null,
): string {
  const n = new Decimal(qty || 0);
  const formatted = n.isInteger()
    ? n.toFixed(0)
    : n.toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toFixed(6).replace(/\.?0+$/, '');
  const uom = canonicalizeEntryUomLabel(uomName);
  return `${formatted} ${uom}`;
}

/**
 * Base qty → entry display with UoM (SSOT for transfer / issue print & detail).
 */
export function formatBaseQtyInEntryUom(
  baseQty: number | string,
  conversionFactor: number | string | null | undefined,
  uomName?: string | null,
): string {
  return formatQtyWithUom(displayQtyFromBase(baseQty, conversionFactor ?? 1), uomName);
}

export function convertPoLineQuantityForUomChange(
  quantity: string | number,
  oldFactor: number | string,
  newFactor: number | string,
): string {
  const baseQty = poLineBaseQuantity(quantity, oldFactor);
  return displayQtyFromBase(baseQty, newFactor);
}

export interface PoLineUomState {
  quantity: string;
  unitCost: string;
  lineTotal: string;
  baseCost: string;
  selectedUomId?: string | null;
  selectedUomName?: string;
  conversionFactor?: string;
  /** Base-unit reorder suggestion, retained until the user edits the quantity. */
  reorderBaseQty?: string;
  /** True once the line's displayed values belong to its selected unit. */
  uomInitialized?: boolean;
  /** True when the user changed the quantity before the units finished loading. */
  quantityEdited?: boolean;
  /** True when the user changed the cost before the units finished loading. */
  costEdited?: boolean;
  /** Saved line whose conversion factor was not included in the API response. */
  savedFactorMissing?: boolean;
}

export interface PoLineUomSelection {
  uomId: string | null;
  factor: string;
  uomName: string;
  initial?: boolean;
}

/** Reorder demand is stored in base units; order enough whole purchase units to cover it. */
export function poReorderQuantityForUom(baseQty: string | number, factor: string | number): string {
  const f = new Decimal(normalizeConversionFactor(factor));
  const base = new Decimal(baseQty || 0);
  if (f.eq(1)) return base.toFixed();
  const exact = base.div(f);
  if (exact.isInteger()) return exact.toFixed(0);
  return exact.toDecimalPlaces(0, Decimal.ROUND_UP).toFixed(0);
}

/**
 * Shared create/edit PO unit change.
 * User selection keeps the number of ordered units and converts the cost per unit.
 * Initial selection of a purchase unit converts the base-unit reorder suggestion.
 */
export function changePoLineUom<T extends PoLineUomState>(
  item: T,
  selection: PoLineUomSelection,
): T {
  const factor = normalizeConversionFactor(selection.factor);
  const oldFactor = normalizeConversionFactor(item.conversionFactor);
  const sameUnit =
    (item.selectedUomId ?? null) === selection.uomId &&
    new Decimal(oldFactor).eq(factor);

  if (
    item.savedFactorMissing &&
    (selection.initial || (item.selectedUomId ?? null) === selection.uomId)
  ) {
    // Resolve the saved unit from the selector without changing the saved money.
    return {
      ...item,
      baseCost: poLineBaseCostFromDisplay(item.unitCost, factor),
      conversionFactor: factor,
      selectedUomId: selection.uomId,
      selectedUomName: selection.uomName,
      savedFactorMissing: false,
    };
  }

  // Opening or synchronizing an existing line must not rewrite saved values.
  if (item.uomInitialized && (selection.initial || sameUnit) && new Decimal(oldFactor).eq(factor)) {
    return {
      ...item,
      selectedUomId: selection.uomId,
      selectedUomName: selection.uomName,
    };
  }

  let quantity = item.quantity;
  if (!item.uomInitialized && selection.initial && item.reorderBaseQty !== undefined && !item.quantityEdited) {
    quantity = poReorderQuantityForUom(item.reorderBaseQty, factor);
  }

  let baseCost = item.baseCost;
  let unitCost: string;

  if (!item.uomInitialized && item.costEdited) {
    // The user entered a cost while the selector already displayed the target unit.
    unitCost = item.unitCost;
    baseCost = poLineBaseCostFromDisplay(unitCost, factor);
  } else {
    if (baseCost === '' || baseCost == null) {
      baseCost = poLineBaseCostFromDisplay(item.unitCost, oldFactor);
    }
    unitCost = poLineDisplayUnitCost(baseCost, factor);
  }

  let lineTotal = item.lineTotal;
  try {
    lineTotal = poLineTotal(quantity || 0, unitCost || 0);
  } catch {
    // Keep the current total while an input is incomplete.
  }

  return {
    ...item,
    selectedUomId: selection.uomId,
    quantity,
    unitCost,
    lineTotal,
    baseCost,
    conversionFactor: factor,
    selectedUomName: selection.uomName,
    uomInitialized: true,
    reorderBaseQty: undefined,
  };
}

/** Compare a purchase-unit cost with a reference cost expressed in base or another unit. */
export function poCostVariance(
  unitCost: number | string,
  referenceCost: number | string,
  referenceFactor: number | string = 1,
): { absolute: number; percent: number; baseline: number } | null {
  const baseline = PricingEngine.denormalizeBaseUnitCost(
    referenceCost || 0,
    normalizeConversionFactor(referenceFactor),
  );
  if (!baseline.gt(0)) return null;
  const diff = new Decimal(unitCost || 0).minus(baseline);
  return {
    absolute: diff.toNumber(),
    percent: diff.div(baseline).times(100).toNumber(),
    baseline: baseline.toNumber(),
  };
}

export function poLineDisplayUnitCost(
  baseCost: number | string,
  factor: number | string = 1,
): string {
  const b = Number(baseCost) || 0;
  const f = Number(factor) || 1;
  return new Decimal(b)
    .times(f)
    .toDecimalPlaces(PO_UNIT_COST_MIN_DP, Decimal.ROUND_HALF_UP)
    .toFixed(PO_UNIT_COST_MIN_DP);
}

export function poLineBaseCostFromDisplay(
  unitCost: number | string,
  factor: number | string = 1,
): string {
  const c = Number(unitCost) || 0;
  const f = Number(factor) || 1;
  if (f <= 0) {
    return formatUnitAtDp(new Decimal(c), PO_UNIT_COST_MAX_DP);
  }
  // Keep enough precision so total-led units (e.g. 7000÷24) survive UoM round-trips
  return formatUnitAtDp(new Decimal(c).div(f), PO_UNIT_COST_MAX_DP);
}

function formatUnitAtDp(value: Decimal, dp: number): string {
  let s = value.toDecimalPlaces(dp, Decimal.ROUND_HALF_UP).toFixed(dp);
  // Strip trailing zeros (200.000000 → 200); keep at least 2dp for currency look
  if (s.includes('.')) {
    s = s.replace(/0+$/, '').replace(/\.$/, '');
  }
  if (!s.includes('.')) {
    s = `${s}.00`;
  } else {
    const parts = s.split('.');
    if (parts[1].length < PO_UNIT_COST_MIN_DP) {
      s = `${parts[0]}.${parts[1].padEnd(PO_UNIT_COST_MIN_DP, '0')}`;
    }
  }
  return s;
}

/** Format a manually entered unit cost to 2dp (unit-cost lead). */
export function formatPoUnitCost(unitCost: number | string): string {
  const n = new Decimal(unitCost || 0);
  if (!n.isFinite() || n.lt(0)) return '0.00';
  return n
    .toDecimalPlaces(PO_UNIT_COST_MIN_DP, Decimal.ROUND_HALF_UP)
    .toFixed(PO_UNIT_COST_MIN_DP);
}

/**
 * Unit-cost field blur.
 * Never 2dp-snap a total-led precise unit (that rewrites 7000.00 → 7000.08).
 * Returns null when the displayed unit should be left unchanged.
 */
export function resolveUnitCostAfterBlur(
  quantity: number | string,
  unitCostRaw: number | string,
  lineTotal: number | string,
): string | null {
  const raw = String(unitCostRaw ?? '').trim();
  const n = parseFloat(raw);
  if (!Number.isFinite(n) || raw === '') return null;
  const as2 = formatPoUnitCost(n);
  if (isPoLineMoneyConsistent(quantity, as2, lineTotal)) {
    return raw === as2 ? null : as2;
  }
  // Precise unit already matches line total — keep it
  if (isPoLineMoneyConsistent(quantity, raw, lineTotal)) {
    return null;
  }
  // Unit was edited away from the line total → unit leads at 2dp
  return as2;
}

export function poLineTotal(quantity: number | string, unitCost: number | string): string {
  return PricingEngine.calculateLineTotal(quantity, unitCost)
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    .toFixed(2);
}

export function isPoLineMoneyConsistent(
  quantity: number | string,
  unitCost: number | string,
  lineTotal: number | string,
  eps = 0.005,
): boolean {
  const pe = PricingEngine.calculateLineTotal(quantity, unitCost).toDecimalPlaces(
    2,
    Decimal.ROUND_HALF_UP,
  );
  return pe.minus(new Decimal(lineTotal || 0)).abs().lte(eps);
}

/**
 * Hydrate PO line money from DB / API.
 * Prefer stored 2dp line total when present; if unit is the classic 2dp truncation
 * that no longer matches, re-derive unit so Edit does not show 7000.08 for a stored 7000.
 * When stored total already equals PE(qty×2dp unit) (legacy bad row), keep that pair.
 */
export function hydratePoLineMoney(
  quantity: number | string,
  unitCost: number | string,
  storedLineTotal?: number | string | null,
): { unitCost: string; lineTotal: string } {
  const qty = new Decimal(quantity || 0);
  if (qty.lte(0)) {
    return { unitCost: '0.00', lineTotal: '0.00' };
  }
  const unitRaw = String(unitCost ?? '').trim();
  const storedRaw =
    storedLineTotal == null || storedLineTotal === ''
      ? ''
      : String(storedLineTotal).trim();

  if (storedRaw !== '') {
    const stored = new Decimal(storedRaw);
    if (stored.isFinite() && stored.gte(0)) {
      const target = stored.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
      if (unitRaw !== '' && isPoLineMoneyConsistent(quantity, unitRaw, target)) {
        return { unitCost: unitRaw, lineTotal: target };
      }
      return syncPoLineFromEnteredTotal(quantity, target);
    }
  }

  if (unitRaw === '' || unitRaw === '.' || unitRaw === '-') {
    return { unitCost: '0.00', lineTotal: '0.00' };
  }
  return {
    unitCost: unitRaw,
    lineTotal: poLineTotal(quantity, unitRaw),
  };
}

/**
 * Find the smallest unit-cost decimal precision (2–6) where PE(qty×unit) == target total.
 */
export function resolveUnitCostForLineTotal(
  quantity: number | string,
  lineTotal: number | string,
): string {
  const qty = new Decimal(quantity || 0);
  const target = new Decimal(lineTotal || 0).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  if (qty.lte(0)) return '0.00';
  const exact = target.div(qty);
  for (let dp = PO_UNIT_COST_MIN_DP; dp <= PO_UNIT_COST_MAX_DP; dp++) {
    const unit = formatUnitAtDp(exact, dp);
    if (poLineTotal(quantity, unit) === target.toFixed(2)) {
      return unit;
    }
  }
  // Last resort: max precision, still keep the caller's line total as authority elsewhere
  return formatUnitAtDp(exact, PO_UNIT_COST_MAX_DP);
}

/**
 * Line-total lead: KEEP the entered 2dp total; derive unit with only enough decimals.
 * Never rewrite 7000.00 → 7000.08.
 */
export function syncPoLineFromEnteredTotal(
  quantity: number | string,
  enteredLineTotal: number | string,
): { unitCost: string; lineTotal: string } {
  const qty = new Decimal(quantity || 0);
  const raw = String(enteredLineTotal ?? '').trim();
  if (qty.lte(0)) {
    return { unitCost: '0.00', lineTotal: '0.00' };
  }
  if (raw === '' || raw === '.' || raw === '-') {
    return { unitCost: '0.00', lineTotal: raw };
  }
  const entered = new Decimal(raw);
  if (!entered.isFinite() || entered.lt(0)) {
    return { unitCost: '0.00', lineTotal: raw };
  }

  const lineTotal = entered.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
  const unitCost = resolveUnitCostForLineTotal(quantity, lineTotal);
  return { unitCost, lineTotal };
}

/** While typing a line total: preview unit cost (minimal dp) when parseable. */
export function deriveUnitCostWhileEditingLineTotal(
  quantity: number | string,
  rawLineTotal: string,
): string | null {
  const qty = new Decimal(quantity || 0);
  if (qty.lte(0)) return null;
  const n = parseFloat(rawLineTotal);
  if (!Number.isFinite(n) || n < 0) return null;
  return resolveUnitCostForLineTotal(quantity, n.toFixed(2));
}

/**
 * Save finalize:
 * - If line total is set and unit was derived for it (or pair inconsistent at 2dp unit),
 *   preserve line total and resolve precise unit.
 * - If unit-led and consistent at 2dp, keep 2dp unit + PE line.
 */
export function finalizePoLineForSave(
  quantity: number | string,
  unitCost: number | string,
  lineTotal?: number | string | null,
): { unitCost: string; lineTotal: string } {
  const qty = new Decimal(quantity || 0);
  if (qty.lte(0)) {
    return { unitCost: '0.00', lineTotal: '0.00' };
  }
  const unitRaw = String(unitCost ?? '').trim();
  const lineRaw = lineTotal == null ? '' : String(lineTotal).trim();

  if (lineRaw !== '') {
    const line = new Decimal(lineRaw);
    if (line.isFinite() && line.gte(0)) {
      const target = line.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
      // Prefer preserving entered/saved line total whenever present
      if (unitRaw !== '' && isPoLineMoneyConsistent(quantity, unitRaw, target)) {
        return { unitCost: unitRaw.includes('.') ? unitRaw : formatPoUnitCost(unitRaw), lineTotal: target };
      }
      return syncPoLineFromEnteredTotal(quantity, target);
    }
  }

  const unit2 = formatPoUnitCost(unitRaw || 0);
  return { unitCost: unit2, lineTotal: poLineTotal(quantity, unit2) };
}
