/**
 * Plan module surface SSOT — nested tabs / companions for full module function.
 *
 * Selecting a plan module must not expose dead tabs or 403 APIs.
 * Layout hubs (Inventory, Accounting) MUST filter nested items through this map.
 */

/** Nested routes that require a plan feature other than (or in addition to) the hub. */
export const PLAN_NESTED_SURFACE_GATES: readonly {
  pathPrefix: string;
  /** Plan feature required to show the tab and open the route. */
  feature: string;
  hub: 'inventory' | 'accounting' | 'layout';
  label: string;
}[] = [
  {
    pathPrefix: '/inventory/purchase-orders',
    feature: 'purchase_orders',
    hub: 'inventory',
    label: 'Purchase Orders',
  },
  // Goods receipts stay on inventory (manual GR without PO) — see App + server.
  {
    pathPrefix: '/accounting/expenses',
    feature: 'expenses',
    hub: 'accounting',
    label: 'Expenses',
  },
  {
    pathPrefix: '/accounting/expense-categories',
    feature: 'expenses',
    hub: 'accounting',
    label: 'Expense Categories',
  },
  {
    pathPrefix: '/accounting/supplier-payments',
    feature: 'purchase_orders',
    hub: 'accounting',
    label: 'Supplier Payments',
  },
  {
    pathPrefix: '/expenses',
    feature: 'expenses',
    hub: 'layout',
    label: 'Expenses (standalone)',
  },
] as const;

/**
 * Companions that must also be on the plan for the selected module to be fully usable.
 * Enforced at plan save (normalize) so Platform Admin cannot assign a hollow module.
 */
export const PLAN_MODULE_REQUIRES: Readonly<Record<string, readonly string[]>> = {
  // Sales history/targets UI; sale posting API remains under pos.
  sales: ['pos'],
  // Restaurant FOH needs order pay + print paths gated by pos today.
  restaurant: ['pos'],
  // Procurement needs stock + vendor master.
  purchase_orders: ['inventory', 'suppliers'],
  // Quotes attach to customer master.
  quotations: ['customers'],
  // AR invoices / CN-DN attach to customers.
  invoices: ['customers'],
  // Distribution fulfillment needs customers + stock.
  distribution: ['customers', 'inventory'],
};

/** Inventory primary/more nav ids that need an extra plan feature. */
export const INVENTORY_NAV_PLAN_FEATURE: Readonly<Record<string, string>> = {
  'purchase-orders': 'purchase_orders',
  reports: 'reports',
};

/** Accounting sidebar paths → required plan feature (beyond accounting hub). */
export const ACCOUNTING_NAV_PLAN_FEATURE: Readonly<Record<string, string>> = {
  '/accounting/expenses': 'expenses',
  '/accounting/expense-categories': 'expenses',
  '/accounting/supplier-payments': 'purchase_orders',
  '/accounting/credit-debit-notes': 'invoices',
};

/** Cashier lockdown nav path → plan feature (settings has no plan module). */
export const CASHIER_NAV_PLAN_FEATURE: Readonly<Record<string, string>> = {
  '/pos': 'pos',
  '/orders-queue': 'pos',
  '/sales': 'sales',
  '/customers': 'customers',
  '/inventory/stock-levels': 'inventory',
  '/restaurant': 'restaurant',
  '/restaurant/kitchen': 'restaurant',
  '/expenses': 'expenses',
  '/reports': 'reports',
  '/delivery': 'distribution',
  '/quotations': 'quotations',
};

export function nestedFeatureForPath(pathname: string): string | null {
  const hit = PLAN_NESTED_SURFACE_GATES.find(
    (s) => pathname === s.pathPrefix || pathname.startsWith(`${s.pathPrefix}/`),
  );
  return hit?.feature ?? null;
}

export function missingModuleCompanions(
  features: readonly string[],
): Array<{ module: string; missing: string[] }> {
  const set = new Set(features);
  const out: Array<{ module: string; missing: string[] }> = [];
  for (const [mod, reqs] of Object.entries(PLAN_MODULE_REQUIRES)) {
    if (!set.has(mod)) continue;
    const missing = reqs.filter((r) => !set.has(r));
    if (missing.length) out.push({ module: mod, missing });
  }
  return out;
}

/** Expand features with required companions (idempotent, catalog-agnostic). */
export function expandPlanModuleCompanions(features: readonly string[]): string[] {
  const set = new Set(features.map((f) => String(f).trim()).filter(Boolean));
  let changed = true;
  while (changed) {
    changed = false;
    for (const [mod, reqs] of Object.entries(PLAN_MODULE_REQUIRES)) {
      if (!set.has(mod)) continue;
      for (const r of reqs) {
        if (!set.has(r)) {
          set.add(r);
          changed = true;
        }
      }
    }
  }
  return [...set];
}
