/**
 * Product cost, margin, and inventory valuation visibility.
 * Selling price stays visible. Cost is granted only by inventory.cost_view.
 */

export const COST_VIEW_PERMISSION = 'inventory.cost_view' as const;

/** Field names stripped from API JSON when the viewer lacks inventory.cost_view. */
export const COST_SENSITIVE_FIELD_NAMES = [
  'cost',
  'costPrice',
  'cost_price',
  'costOverride',
  'cost_override',
  'displayCost',
  'display_cost',
  'averageCost',
  'average_cost',
  'lastCost',
  'last_cost',
  'unitCost',
  'unit_cost',
  'unitCogs',
  'unit_cogs',
  'allocatedCost',
  'allocated_cost',
  'allocatedCostPerBase',
  'allocated_cost_per_base',
  'allocatedTotalCost',
  'allocated_total_cost',
  'totalCost',
  'total_cost',
  'itemCost',
  'item_cost',
  'lineCost',
  'line_cost',
  'baseCost',
  'base_cost',
  'originalCostPrice',
  'original_cost_price',
  'avgCostPrice',
  'avg_cost_price',
  'avg_cost',
  'giftCost',
  'gift_cost',
  'cogs',
  'totalCogs',
  'total_cogs',
  'cogsAmount',
  'cogs_amount',
  'foodCost',
  'food_cost',
  'foodCostPercent',
  'food_cost_percent',
  'inventoryValue',
  'inventory_value',
  'stockValue',
  'stock_value',
  'batchValue',
  'batch_value',
  'valuation',
  'runningValuation',
  'running_valuation',
  'currentValuation',
  'current_valuation',
  'totalInValue',
  'total_in_value',
  'costVariance',
  'cost_variance',
  'avg_margin',
  'averageMargin',
  'averageMarginPercent',
  'average_margin_percent',
  'poUnitPrice',
  'po_unit_price',
  'profit',
  'totalProfit',
  'total_profit',
  'grossProfit',
  'gross_profit',
  'profitMargin',
  'profit_margin',
  'profitMarginPct',
  'profit_margin_pct',
  'profit_margin_percent',
  'profitMarginPercent',
  'profit_margin_percentage',
  'profitMarginPercentage',
  'avgProfitMargin',
  'avg_profit_margin',
  'overallProfitMargin',
  'overall_profit_margin',
  'grossProfitMargin',
  'gross_profit_margin',
  'margin',
  'marginPct',
  'margin_pct',
  'markup',
  'markupPct',
  'markup_pct',
  'lostProfit',
  'lost_profit',
  'netProfitImpact',
  'net_profit_impact',
  'unitCostPerBase',
  'unit_cost_per_base',
] as const;

const COST_FIELD_SET = new Set<string>(COST_SENSITIVE_FIELD_NAMES);

/** True when a JSON key is cost, profit, margin, COGS, or inventory valuation. */
export function isCostSensitiveField(key: string): boolean {
  if (COST_FIELD_SET.has(key)) return true;
  const lower = key.toLowerCase();
  if (
    lower.includes('profit') ||
    lower.includes('margin') ||
    lower.includes('cogs') ||
    lower.includes('valuation')
  ) {
    return true;
  }
  return lower.includes('cost');
}

export function canViewProductCost(permissions: Iterable<string> | null | undefined): boolean {
  if (!permissions) return false;
  const keys = permissions instanceof Set ? permissions : new Set(permissions);
  return keys.has(COST_VIEW_PERMISSION);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Recursively drop cost/profit/margin fields. Dates, arrays, and primitives stay intact. */
export function redactCostFields<T>(payload: T): T {
  return redactValue(payload) as T;
}

function redactValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => redactValue(entry));
  }
  if (!isPlainObject(value)) {
    return value;
  }
  const out: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(value)) {
    if (isCostSensitiveField(key)) continue;
    out[key] = redactValue(nested);
  }
  return out;
}
