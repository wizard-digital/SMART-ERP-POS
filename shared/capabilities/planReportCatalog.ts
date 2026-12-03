/**
 * Plan report entitlements — which individual reports a plan unlocks.
 *
 * Pattern (Stripe Entitlements / Salesforce Editions):
 *   Module `reports` (or `basic_reports`) = suite on/off
 *   Entitlement `report.<id>` = individual report card + route
 *
 * If a plan has module `reports` but zero `report.*` rows, defaults from
 * defaultOnTiers apply (backward compatible with module-only matrix).
 */

export interface PlanReportDef {
  id: string;
  label: string;
  description: string;
  /** Client route path */
  path: string;
  group: 'sales' | 'inventory' | 'finance' | 'operations' | 'tax';
  /** Parent module that must also be on the plan */
  requiresModule: 'reports' | 'basic_reports';
  /** When plan has reports module but no explicit report.* rows, unlock on these tiers */
  defaultOnTiers: readonly ('FREE' | 'STARTER' | 'PROFESSIONAL' | 'ENTERPRISE')[];
}

export const PLAN_REPORT_CATALOG: readonly PlanReportDef[] = [
  {
    id: 'report.sales_analysis',
    label: 'Sales analysis',
    description: 'Sales trends, mix, and receipt breakdowns',
    path: '/reports/sales-analysis',
    group: 'sales',
    requiresModule: 'reports',
    defaultOnTiers: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.orders',
    label: 'Orders report',
    description: 'Completed and cancelled orders',
    path: '/reports/orders',
    group: 'sales',
    requiresModule: 'reports',
    defaultOnTiers: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.business_performance',
    label: 'Business performance',
    description: 'KPI strip and period performance',
    path: '/reports/business-performance',
    group: 'sales',
    requiresModule: 'reports',
    defaultOnTiers: ['PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.expenses',
    label: 'Expense reports',
    description: 'Expense by category, vendor, trends',
    path: '/reports/expenses',
    group: 'finance',
    requiresModule: 'reports',
    defaultOnTiers: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.tax_compliance',
    label: 'Tax compliance',
    description: 'VAT / WHT registers and liability',
    path: '/reports/tax-compliance',
    group: 'tax',
    requiresModule: 'reports',
    defaultOnTiers: ['PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.liquidity_movements',
    label: 'Liquidity movements',
    description: 'Cash and liquidity movement analysis',
    path: '/reports/liquidity-movements',
    group: 'finance',
    requiresModule: 'reports',
    defaultOnTiers: ['PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.inventory_valuation',
    label: 'Inventory valuation',
    description: 'Stock book value from cost layers',
    path: '/reports/inventory/valuation',
    group: 'inventory',
    requiresModule: 'reports',
    defaultOnTiers: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.inventory_reconciliation',
    label: 'Inventory reconciliation',
    description: 'Subledger vs GL control account',
    path: '/reports/inventory/reconciliation',
    group: 'inventory',
    requiresModule: 'reports',
    defaultOnTiers: ['PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.inventory_analytics',
    label: 'Inventory analytics',
    description: 'ABC, velocity, dead stock',
    path: '/reports/inventory/analytics',
    group: 'inventory',
    requiresModule: 'reports',
    defaultOnTiers: ['PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.inventory_margins',
    label: 'Price & margin analysis',
    description: 'Margin and markup on stock',
    path: '/reports/inventory/margins',
    group: 'inventory',
    requiresModule: 'reports',
    defaultOnTiers: ['PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.store_issues',
    label: 'Store issue audit',
    description: 'Posted issues and reversals',
    path: '/reports/inventory/store-issues',
    group: 'operations',
    requiresModule: 'reports',
    defaultOnTiers: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.store_network',
    label: 'Store network',
    description: 'Multistore stock and transfers',
    path: '/reports/inventory/network',
    group: 'inventory',
    requiresModule: 'reports',
    defaultOnTiers: ['PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.reorder',
    label: 'Reorder dashboard',
    description: 'Reorder points and suggestions',
    path: '/reports/reorder',
    group: 'operations',
    requiresModule: 'reports',
    defaultOnTiers: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.category_intelligence',
    label: 'Category intelligence',
    description: 'Cross-module category analysis',
    path: '/reports/category-intelligence',
    group: 'operations',
    requiresModule: 'reports',
    defaultOnTiers: ['PROFESSIONAL', 'ENTERPRISE'],
  },
] as const;

export const PLAN_REPORT_IDS = PLAN_REPORT_CATALOG.map((r) => r.id) as readonly string[];

const BY_ID = new Map(PLAN_REPORT_CATALOG.map((r) => [r.id, r]));
const BY_PATH = new Map(PLAN_REPORT_CATALOG.map((r) => [r.path, r]));

export function isPlanReportId(value: unknown): value is string {
  return typeof value === 'string' && BY_ID.has(value);
}

export function getPlanReport(id: string): PlanReportDef | undefined {
  return BY_ID.get(id);
}

export function getPlanReportByPath(path: string): PlanReportDef | undefined {
  const normalized = path.split('?')[0].replace(/\/$/, '') || path;
  return BY_PATH.get(normalized);
}

export function normalizePlanReportIds(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    const id = String(raw ?? '').trim();
    if (!id || !BY_ID.has(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** Default report set for a base tier when no explicit report.* rows exist. */
export function defaultReportIdsForTier(
  tier: 'FREE' | 'STARTER' | 'PROFESSIONAL' | 'ENTERPRISE',
): string[] {
  return PLAN_REPORT_CATALOG.filter((r) => r.defaultOnTiers.includes(tier)).map((r) => r.id);
}

/**
 * Resolve whether a report is unlocked for a tenant entitlement list.
 * - Explicit catalog `report.*` rows = allow-list (plus optional `report._none` deny-all marker)
 * - Else if reports/basic_reports module on = default pack for baseTier
 * - Else deny
 */
export function resolveReportAccess(
  entitlements: readonly string[],
  reportId: string,
  baseTier: 'FREE' | 'STARTER' | 'PROFESSIONAL' | 'ENTERPRISE' = 'FREE',
): boolean {
  if (!isPlanReportId(reportId)) return false;
  const ents = entitlements.map((e) => String(e));
  if (ents.includes(reportId)) return true;
  const explicit = ents.filter((e) => e.startsWith('report.'));
  if (explicit.length > 0) return false; // includes report._none → deny all catalog reports
  const def = BY_ID.get(reportId);
  if (!def) return false;
  if (!ents.includes(def.requiresModule) && !ents.includes('reports') && !ents.includes('basic_reports')) {
    return false;
  }
  return defaultReportIdsForTier(baseTier).includes(reportId);
}

export function resolveReportAccessByPath(
  entitlements: readonly string[],
  path: string,
  baseTier: 'FREE' | 'STARTER' | 'PROFESSIONAL' | 'ENTERPRISE' = 'FREE',
): boolean {
  const report = getPlanReportByPath(path);
  if (!report) return true; // uncatalogued report paths: parent module gate only
  return resolveReportAccess(entitlements, report.id, baseTier);
}
