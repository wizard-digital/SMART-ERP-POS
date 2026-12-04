/**
 * Plan feature catalog — modules a platform admin can assign to FREE/STARTER/…
 *
 * Benchmarked against the live tenant sidebar + App/server requireFeature map:
 * each first-class product surface is its own entitlement so tenants only get
 * modules we assign (fail-closed). PLAN_LIMITS remains the default seed;
 * live assignment is platform_plan_features → planFeatureService.
 */

export interface PlanFeatureDef {
  id: string;
  label: string;
  description: string;
  /** Hint group for Platform Plans UI */
  group: 'commerce' | 'inventory' | 'finance' | 'people' | 'platform';
}

export const PLAN_FEATURE_CATALOG: readonly PlanFeatureDef[] = [
  // Commerce — counter + sell cycle
  { id: 'pos', label: 'POS', description: 'Point of sale checkout and order queue', group: 'commerce' },
  { id: 'restaurant', label: 'Restaurant', description: 'FOH, kitchen display, recipes, kitchen production', group: 'commerce' },
  {
    id: 'sales',
    label: 'Sales',
    description: 'Sales history and sales targets (POS checkout remains under POS)',
    group: 'commerce',
  },
  { id: 'customers', label: 'Customers', description: 'Customer master and balances', group: 'commerce' },
  { id: 'quotations', label: 'Quotations', description: 'Quotes and quote conversion', group: 'commerce' },
  { id: 'invoices', label: 'Invoices', description: 'AR invoices and billing', group: 'commerce' },
  { id: 'distribution', label: 'Distribution', description: 'Sales orders, dispatch, and delivery notes', group: 'commerce' },
  { id: 'crm', label: 'CRM', description: 'CRM / customer pipeline', group: 'commerce' },
  { id: 'pricing', label: 'Pricing', description: 'Price lists and rules', group: 'commerce' },
  { id: 'basic_reports', label: 'Basic reports', description: 'Core operational reports', group: 'commerce' },
  { id: 'reports', label: 'Reports', description: 'Full report suite', group: 'commerce' },

  // Inventory / procurement
  { id: 'inventory', label: 'Inventory', description: 'Stock, lots, warehouses, internal supply', group: 'inventory' },
  { id: 'suppliers', label: 'Suppliers', description: 'Supplier master and vendor management', group: 'inventory' },
  { id: 'purchase_orders', label: 'Purchase orders', description: 'Procurement POs, receiving, supplier payments', group: 'inventory' },

  // Finance
  { id: 'accounting', label: 'Accounting', description: 'GL, journals, banking, treasury, financials', group: 'finance' },
  { id: 'expenses', label: 'Expenses', description: 'Expense capture and posting', group: 'finance' },

  // People
  { id: 'hr', label: 'HR / Payroll', description: 'Employees, leave, payroll', group: 'people' },

  // Platform meta entitlements
  { id: 'edge_sync', label: 'Edge sync', description: 'Offline / edge device sync', group: 'platform' },
  { id: 'api_access', label: 'API access', description: 'External API integrations', group: 'platform' },
  { id: 'custom_domain', label: 'Custom domain', description: 'Tenant custom domain support', group: 'platform' },
  { id: 'priority_support', label: 'Priority support', description: 'Priority support entitlement', group: 'platform' },
] as const;

export const PLAN_FEATURE_IDS = PLAN_FEATURE_CATALOG.map((f) => f.id) as readonly string[];

const BY_ID = new Map(PLAN_FEATURE_CATALOG.map((f) => [f.id, f]));

export function isPlanFeatureId(value: unknown): value is string {
  return typeof value === 'string' && BY_ID.has(value);
}

export function normalizePlanFeatureIds(features: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of features) {
    const id = String(raw ?? '').trim();
    if (!id || !BY_ID.has(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** Modules only — strips report.* entitlements. */
export function partitionPlanEntitlements(entitlements: readonly string[]): {
  modules: string[];
  reports: string[];
} {
  const modules: string[] = [];
  const reports: string[] = [];
  for (const raw of entitlements) {
    const id = String(raw ?? '').trim();
    if (!id) continue;
    if (id.startsWith('report.')) reports.push(id);
    else if (BY_ID.has(id)) modules.push(id);
  }
  return {
    modules: normalizePlanFeatureIds(modules),
    reports: [...new Set(reports)],
  };
}
