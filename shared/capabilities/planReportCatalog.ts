/**
 * Plan report entitlements — SSOT for Platform Plans → tenant report access.
 *
 * Sources (must stay closed):
 *   - Hub cards: samplepos.client ReportsPage REPORT_OPTIONS (hubKey)
 *   - Dedicated routes: App.tsx /reports/* + ReportFeatureGate (path)
 *
 * Regenerate hub coverage: node SamplePOS.Server/scripts/_gen-plan-report-catalog.mjs
 * Pattern: Stripe Entitlements / Salesforce Editions (module + item entitlements).
 */

export interface PlanReportDef {
  id: string;
  label: string;
  description: string;
  /** Dedicated client route, or null when the report lives on the /reports hub only */
  path: string | null;
  /** ReportsPage REPORT_OPTIONS.value — null for path-only pages */
  hubKey: string | null;
  group: 'sales' | 'inventory' | 'finance' | 'operations' | 'tax';
  requiresModule: 'reports' | 'basic_reports';
  defaultOnTiers: readonly ('FREE' | 'STARTER' | 'PROFESSIONAL' | 'ENTERPRISE')[];
}

export const PLAN_REPORT_CATALOG: readonly PlanReportDef[] = [
  {
    id: 'report.ap_ledger',
    label: "Accounts Payable Ledger",
    description: "Accounts Payable Ledger",
    path: null,
    hubKey: 'AP_LEDGER',
    group: 'operations',
    requiresModule: 'reports',
    defaultOnTiers: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.ar_ledger',
    label: "Accounts Receivable Ledger",
    description: "Accounts Receivable Ledger",
    path: null,
    hubKey: 'AR_LEDGER',
    group: 'sales',
    requiresModule: 'reports',
    defaultOnTiers: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.best_selling_products',
    label: "Best Selling Products",
    description: "Best Selling Products",
    path: null,
    hubKey: 'BEST_SELLING_PRODUCTS',
    group: 'sales',
    requiresModule: 'reports',
    defaultOnTiers: ['FREE', 'STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.business_performance',
    label: "Business performance",
    description: "KPI strip and period performance",
    path: '/reports/business-performance',
    hubKey: null,
    group: 'sales',
    requiresModule: 'reports',
    defaultOnTiers: ['PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.cancelled_orders_report',
    label: "Cancelled Orders Report",
    description: "Cancelled Orders Report",
    path: null,
    hubKey: 'CANCELLED_ORDERS_REPORT',
    group: 'sales',
    requiresModule: 'reports',
    defaultOnTiers: ['FREE', 'STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.cash_register_movement_breakdown',
    label: "Cash Register Movement Breakdown",
    description: "Cash Register Movement Breakdown",
    path: null,
    hubKey: 'CASH_REGISTER_MOVEMENT_BREAKDOWN',
    group: 'finance',
    requiresModule: 'reports',
    defaultOnTiers: ['PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.cash_register_session',
    label: "Cash Register Session Summary",
    description: "Cash Register Session Summary",
    path: null,
    hubKey: 'CASH_REGISTER_SESSION',
    group: 'finance',
    requiresModule: 'reports',
    defaultOnTiers: ['PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.cash_register_session_history',
    label: "Cash Register Session History",
    description: "Cash Register Session History",
    path: null,
    hubKey: 'CASH_REGISTER_SESSION_HISTORY',
    group: 'finance',
    requiresModule: 'reports',
    defaultOnTiers: ['PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.category_intelligence',
    label: "Category intelligence",
    description: "Cross-module category analysis",
    path: '/reports/category-intelligence',
    hubKey: null,
    group: 'operations',
    requiresModule: 'reports',
    defaultOnTiers: ['PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.customer_account_statement',
    label: "Customer Account Statement",
    description: "Customer Account Statement",
    path: null,
    hubKey: 'CUSTOMER_ACCOUNT_STATEMENT',
    group: 'sales',
    requiresModule: 'reports',
    defaultOnTiers: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.customer_aging_report',
    label: "Customer Aging Report",
    description: "Customer Aging Report",
    path: null,
    hubKey: 'CUSTOMER_AGING_REPORT',
    group: 'sales',
    requiresModule: 'reports',
    defaultOnTiers: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.customer_payments',
    label: "Customer Payments",
    description: "Customer Payments",
    path: null,
    hubKey: 'CUSTOMER_PAYMENTS',
    group: 'sales',
    requiresModule: 'reports',
    defaultOnTiers: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.customer_purchase_history',
    label: "Customer Purchase History",
    description: "Customer Purchase History",
    path: null,
    hubKey: 'CUSTOMER_PURCHASE_HISTORY',
    group: 'sales',
    requiresModule: 'reports',
    defaultOnTiers: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.daily_cash_flow',
    label: "Daily Cash Flow",
    description: "Daily Cash Flow",
    path: null,
    hubKey: 'DAILY_CASH_FLOW',
    group: 'finance',
    requiresModule: 'reports',
    defaultOnTiers: ['PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.deleted_items',
    label: "Deleted Items",
    description: "Deleted Items",
    path: null,
    hubKey: 'DELETED_ITEMS',
    group: 'inventory',
    requiresModule: 'reports',
    defaultOnTiers: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.expenses',
    label: "Expense reports",
    description: "Expense by category, vendor, trends",
    path: '/reports/expenses',
    hubKey: null,
    group: 'finance',
    requiresModule: 'reports',
    defaultOnTiers: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.expiring_items',
    label: "Expiring Items",
    description: "Expiring Items",
    path: null,
    hubKey: 'EXPIRING_ITEMS',
    group: 'inventory',
    requiresModule: 'reports',
    defaultOnTiers: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.goods_received',
    label: "Goods Received",
    description: "Goods Received",
    path: null,
    hubKey: 'GOODS_RECEIVED',
    group: 'inventory',
    requiresModule: 'reports',
    defaultOnTiers: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.hourly_sales_analysis',
    label: "Hourly Sales Analysis",
    description: "Hourly Sales Analysis",
    path: null,
    hubKey: 'HOURLY_SALES_ANALYSIS',
    group: 'sales',
    requiresModule: 'reports',
    defaultOnTiers: ['FREE', 'STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.inventory_adjustments',
    label: "Inventory Adjustments",
    description: "Inventory Adjustments",
    path: null,
    hubKey: 'INVENTORY_ADJUSTMENTS',
    group: 'inventory',
    requiresModule: 'reports',
    defaultOnTiers: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.inventory_analytics',
    label: "Inventory analytics",
    description: "ABC, velocity, dead stock",
    path: '/reports/inventory/analytics',
    hubKey: null,
    group: 'inventory',
    requiresModule: 'reports',
    defaultOnTiers: ['PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.inventory_margins',
    label: "Price & margin analysis",
    description: "Margin and markup on stock",
    path: '/reports/inventory/margins',
    hubKey: null,
    group: 'inventory',
    requiresModule: 'reports',
    defaultOnTiers: ['PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.inventory_reconciliation',
    label: "Inventory reconciliation",
    description: "Subledger vs GL control account",
    path: '/reports/inventory/reconciliation',
    hubKey: null,
    group: 'inventory',
    requiresModule: 'reports',
    defaultOnTiers: ['PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.inventory_valuation',
    label: "Inventory valuation",
    description: "Stock book value from cost layers",
    path: '/reports/inventory/valuation',
    hubKey: null,
    group: 'inventory',
    requiresModule: 'reports',
    defaultOnTiers: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.liquidity_movements',
    label: "Liquidity movements",
    description: "Cash and liquidity movement analysis",
    path: '/reports/liquidity-movements',
    hubKey: 'LIQUIDITY_MOVEMENTS',
    group: 'finance',
    requiresModule: 'reports',
    defaultOnTiers: ['PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.low_stock',
    label: "Low Stock Alert",
    description: "Low Stock Alert",
    path: null,
    hubKey: 'LOW_STOCK',
    group: 'inventory',
    requiresModule: 'reports',
    defaultOnTiers: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.note_register',
    label: "Credit / Debit Note Register",
    description: "Credit / Debit Note Register",
    path: null,
    hubKey: 'NOTE_REGISTER',
    group: 'finance',
    requiresModule: 'reports',
    defaultOnTiers: ['PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.orders',
    label: "Orders report",
    description: "Completed and cancelled orders",
    path: '/reports/orders',
    hubKey: 'ORDERS_REPORT',
    group: 'sales',
    requiresModule: 'reports',
    defaultOnTiers: ['FREE', 'STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.payment_report',
    label: "Payment Report",
    description: "Payment Report",
    path: null,
    hubKey: 'PAYMENT_REPORT',
    group: 'finance',
    requiresModule: 'reports',
    defaultOnTiers: ['PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.profit_loss',
    label: "Profit & Loss",
    description: "Profit & Loss",
    path: null,
    hubKey: 'PROFIT_LOSS',
    group: 'finance',
    requiresModule: 'reports',
    defaultOnTiers: ['PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.profit_margin_by_product',
    label: "Profit Margin by Product",
    description: "Profit Margin by Product",
    path: null,
    hubKey: 'PROFIT_MARGIN_BY_PRODUCT',
    group: 'finance',
    requiresModule: 'reports',
    defaultOnTiers: ['PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.purchase_order_summary',
    label: "Purchase Order Summary",
    description: "Purchase Order Summary",
    path: null,
    hubKey: 'PURCHASE_ORDER_SUMMARY',
    group: 'operations',
    requiresModule: 'reports',
    defaultOnTiers: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.purchase_returns_allowances',
    label: "Purchase Returns & Allowances",
    description: "Purchase Returns & Allowances",
    path: null,
    hubKey: 'PURCHASE_RETURNS_ALLOWANCES',
    group: 'finance',
    requiresModule: 'reports',
    defaultOnTiers: ['PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.refund_report',
    label: "Refund / Returns Report",
    description: "Refund / Returns Report",
    path: null,
    hubKey: 'REFUND_REPORT',
    group: 'sales',
    requiresModule: 'reports',
    defaultOnTiers: ['FREE', 'STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.reorder',
    label: "Reorder dashboard",
    description: "Reorder points and suggestions",
    path: '/reports/reorder',
    hubKey: 'REORDER_RECOMMENDATIONS',
    group: 'operations',
    requiresModule: 'reports',
    defaultOnTiers: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.sales_analysis',
    label: "Sales analysis",
    description: "Sales trends, mix, and receipt breakdowns",
    path: '/reports/sales-analysis',
    hubKey: 'SALES_REPORT',
    group: 'sales',
    requiresModule: 'reports',
    defaultOnTiers: ['FREE', 'STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.sales_by_cashier',
    label: "Sales by Cashier",
    description: "Sales by Cashier",
    path: null,
    hubKey: 'SALES_BY_CASHIER',
    group: 'sales',
    requiresModule: 'reports',
    defaultOnTiers: ['FREE', 'STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.sales_by_category',
    label: "Sales by Category",
    description: "Sales by Category",
    path: null,
    hubKey: 'SALES_BY_CATEGORY',
    group: 'sales',
    requiresModule: 'reports',
    defaultOnTiers: ['FREE', 'STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.sales_by_department',
    label: 'Sales by Department',
    description: 'Revenue, discounts, tax, refunds, COGS and margin by tenant-defined Sales Department',
    path: null,
    hubKey: 'SALES_BY_DEPARTMENT',
    group: 'sales',
    requiresModule: 'reports',
    defaultOnTiers: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.department_category_matrix',
    label: 'Department × Category',
    description: 'Sales Department vs product category matrix (snapshotted attribution)',
    path: null,
    hubKey: 'DEPARTMENT_CATEGORY_MATRIX',
    group: 'sales',
    requiresModule: 'reports',
    defaultOnTiers: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  // Report C (revenueByDepartment) is embedded on Business Performance —
  // do not add a separate catalog row with null path+hubKey (breaks HUB_OR_PATH)
  // or duplicate /reports/business-performance (boot SSOT path uniqueness).
  {
    id: 'report.department_profitability',
    label: 'Department Profitability',
    description:
      'Department gross profit, direct expenses, contribution and operating profit (no invented allocations)',
    path: null,
    hubKey: 'DEPARTMENT_PROFITABILITY',
    group: 'sales',
    requiresModule: 'reports',
    defaultOnTiers: ['PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.sales_by_kitchen_station',
    label: 'Sales by Kitchen Station',
    description: 'Operational sales by prep station snapshot (not Sales Department revenue)',
    path: null,
    hubKey: 'SALES_BY_KITCHEN_STATION',
    group: 'sales',
    requiresModule: 'reports',
    defaultOnTiers: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.sales_by_service_channel',
    label: 'Sales by Service Channel',
    description: 'Dine-in / takeaway / delivery (and other channels) from sale channel snapshot',
    path: null,
    hubKey: 'SALES_BY_SERVICE_CHANNEL',
    group: 'sales',
    requiresModule: 'reports',
    defaultOnTiers: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.sales_by_payment_method',
    label: "Sales by Payment Method",
    description: "Sales by Payment Method",
    path: null,
    hubKey: 'SALES_BY_PAYMENT_METHOD',
    group: 'sales',
    requiresModule: 'reports',
    defaultOnTiers: ['FREE', 'STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.sales_comparison',
    label: "Sales Comparison",
    description: "Sales Comparison",
    path: null,
    hubKey: 'SALES_COMPARISON',
    group: 'sales',
    requiresModule: 'reports',
    defaultOnTiers: ['FREE', 'STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.sales_details_report',
    label: "Sales Details Report",
    description: "Sales Details Report",
    path: null,
    hubKey: 'SALES_DETAILS_REPORT',
    group: 'sales',
    requiresModule: 'reports',
    defaultOnTiers: ['FREE', 'STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.sales_returns_allowances',
    label: "Sales Returns & Allowances",
    description: "Sales Returns & Allowances",
    path: null,
    hubKey: 'SALES_RETURNS_ALLOWANCES',
    group: 'finance',
    requiresModule: 'reports',
    defaultOnTiers: ['PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.sales_summary_by_date',
    label: "Sales Summary by Date",
    description: "Sales Summary by Date",
    path: null,
    hubKey: 'SALES_SUMMARY_BY_DATE',
    group: 'sales',
    requiresModule: 'reports',
    defaultOnTiers: ['FREE', 'STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.stock_aging',
    label: "Stock Aging Report",
    description: "Stock Aging Report",
    path: null,
    hubKey: 'STOCK_AGING',
    group: 'inventory',
    requiresModule: 'reports',
    defaultOnTiers: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.stock_movement_analysis',
    label: "Stock Movement Analysis",
    description: "Stock Movement Analysis",
    path: null,
    hubKey: 'STOCK_MOVEMENT_ANALYSIS',
    group: 'inventory',
    requiresModule: 'reports',
    defaultOnTiers: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.store_issues',
    label: "Store issue audit",
    description: "Posted issues and reversals",
    path: '/reports/inventory/store-issues',
    hubKey: null,
    group: 'operations',
    requiresModule: 'reports',
    defaultOnTiers: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.partner_transfers',
    label: "Partner transfer movements",
    description: "Outbound dispatches and inbound partner receipts",
    path: '/reports/inventory/partner-transfers',
    hubKey: null,
    group: 'inventory',
    requiresModule: 'reports',
    defaultOnTiers: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.store_network',
    label: "Store network",
    description: "Multistore stock and transfers",
    path: '/reports/inventory/network',
    hubKey: null,
    group: 'inventory',
    requiresModule: 'reports',
    defaultOnTiers: ['PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.supplier_aging',
    label: "Supplier Aging (Aged Payables)",
    description: "Supplier Aging (Aged Payables)",
    path: null,
    hubKey: 'SUPPLIER_AGING',
    group: 'operations',
    requiresModule: 'reports',
    defaultOnTiers: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.supplier_cost_analysis',
    label: "Supplier Cost Analysis",
    description: "Supplier Cost Analysis",
    path: null,
    hubKey: 'SUPPLIER_COST_ANALYSIS',
    group: 'operations',
    requiresModule: 'reports',
    defaultOnTiers: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.supplier_payment_status',
    label: "Supplier Payment Status",
    description: "Supplier Payment Status",
    path: null,
    hubKey: 'SUPPLIER_PAYMENT_STATUS',
    group: 'operations',
    requiresModule: 'reports',
    defaultOnTiers: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.supplier_statement',
    label: "Supplier Statement",
    description: "Supplier Statement",
    path: null,
    hubKey: 'SUPPLIER_STATEMENT',
    group: 'operations',
    requiresModule: 'reports',
    defaultOnTiers: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.tax_compliance',
    label: "Tax compliance",
    description: "VAT / WHT registers and liability",
    path: '/reports/tax-compliance',
    hubKey: 'TAX_COMPLIANCE',
    group: 'tax',
    requiresModule: 'reports',
    defaultOnTiers: ['PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.tax_reversal',
    label: "Tax Reversal Report",
    description: "Tax Reversal Report",
    path: null,
    hubKey: 'TAX_REVERSAL',
    group: 'finance',
    requiresModule: 'reports',
    defaultOnTiers: ['PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.top_customers',
    label: "Top Customers",
    description: "Top Customers",
    path: null,
    hubKey: 'TOP_CUSTOMERS',
    group: 'sales',
    requiresModule: 'reports',
    defaultOnTiers: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.void_sales_report',
    label: "Void Sales Report",
    description: "Void Sales Report",
    path: null,
    hubKey: 'VOID_SALES_REPORT',
    group: 'sales',
    requiresModule: 'reports',
    defaultOnTiers: ['FREE', 'STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
  {
    id: 'report.waste_damage_report',
    label: "Waste & Damage Report",
    description: "Waste & Damage Report",
    path: null,
    hubKey: 'WASTE_DAMAGE_REPORT',
    group: 'inventory',
    requiresModule: 'reports',
    defaultOnTiers: ['STARTER', 'PROFESSIONAL', 'ENTERPRISE'],
  },
] as const;

export const PLAN_REPORT_IDS = PLAN_REPORT_CATALOG.map((r) => r.id) as readonly string[];

const BY_ID = new Map(PLAN_REPORT_CATALOG.map((r) => [r.id, r]));
const BY_PATH = new Map(
  PLAN_REPORT_CATALOG.filter((r) => r.path).map((r) => [r.path, r]),
);
const BY_HUB = new Map(
  PLAN_REPORT_CATALOG.filter((r) => r.hubKey).map((r) => [r.hubKey, r]),
);

export function isPlanReportId(value: unknown): value is string {
  return typeof value === 'string' && BY_ID.has(value);
}

export function getPlanReport(id: string): PlanReportDef | undefined {
  return BY_ID.get(id);
}

export function getPlanReportByPath(path: string | null | undefined): PlanReportDef | undefined {
  if (!path) return undefined;
  const normalized = path.split('?')[0].replace(/\/$/, '') || path;
  return BY_PATH.get(normalized);
}

export function getPlanReportByHubKey(hubKey: string): PlanReportDef | undefined {
  return BY_HUB.get(hubKey);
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

export function defaultReportIdsForTier(
  tier: 'FREE' | 'STARTER' | 'PROFESSIONAL' | 'ENTERPRISE',
): string[] {
  return PLAN_REPORT_CATALOG.filter((r) => r.defaultOnTiers.includes(tier)).map((r) => r.id);
}

export function resolveReportAccess(
  entitlements: readonly string[],
  reportId: string,
  baseTier: 'FREE' | 'STARTER' | 'PROFESSIONAL' | 'ENTERPRISE' = 'FREE',
): boolean {
  if (!isPlanReportId(reportId)) return false;
  const ents = entitlements.map((e) => String(e));
  if (ents.includes(reportId)) return true;
  const explicit = ents.filter((e) => e.startsWith('report.'));
  if (explicit.length > 0) return false;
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
  const normalized = String(path || '')
    .split('?')[0]
    .replace(/\/$/, '');
  // Orders page serves both ORDERS_REPORT and CANCELLED_ORDERS_REPORT (mode=).
  if (normalized === '/reports/orders') {
    return (
      resolveReportAccess(entitlements, 'report.orders', baseTier) ||
      resolveReportAccess(entitlements, 'report.cancelled_orders_report', baseTier)
    );
  }
  const report = getPlanReportByPath(path);
  // Fail-closed once catalog is the SSOT for /reports/* surfaces.
  if (!report) return false;
  return resolveReportAccess(entitlements, report.id, baseTier);
}

export function resolveReportAccessByHubKey(
  entitlements: readonly string[],
  hubKey: string,
  baseTier: 'FREE' | 'STARTER' | 'PROFESSIONAL' | 'ENTERPRISE' = 'FREE',
): boolean {
  const report = getPlanReportByHubKey(hubKey);
  if (!report) return false; // unknown hub key → fail closed once catalog is complete
  return resolveReportAccess(entitlements, report.id, baseTier);
}
