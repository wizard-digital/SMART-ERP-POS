/**
 * Which RBAC permission unlocks each report. Shared by the reports API and UI.
 */

import { canViewProductCost } from './costVisibility.js';
import { shouldRestrictSalesToOwnUser } from './salesPolicy.js';

export const REPORT_VIEW_PERMISSIONS = [
  'reports.sales_view',
  'reports.inventory_view',
  'reports.financial_view',
  'reports.purchasing_view',
  'reports.customers_view',
  'reports.banking_view',
] as const;

export type ReportViewPermission = (typeof REPORT_VIEW_PERMISSIONS)[number];

export const REPORT_CATEGORY_PERMISSIONS: Record<string, ReportViewPermission> = {
  Sales: 'reports.sales_view',
  Inventory: 'reports.inventory_view',
  Financial: 'reports.financial_view',
  Customer: 'reports.customers_view',
  Supplier: 'reports.purchasing_view',
  Banking: 'reports.banking_view',
};

const S = 'reports.sales_view';
const I = 'reports.inventory_view';
const F = 'reports.financial_view';
const P = 'reports.purchasing_view';
const C = 'reports.customers_view';
const B = 'reports.banking_view';

export const REPORT_TYPE_PERMISSIONS: Record<string, ReportViewPermission> = {
  SALES_REPORT: S,
  BEST_SELLING_PRODUCTS: S,
  SALES_BY_CATEGORY: S,
  SALES_BY_DEPARTMENT: S,
  DEPARTMENT_CATEGORY_MATRIX: S,
  DEPARTMENT_PROFITABILITY: S,
  SALES_BY_KITCHEN_STATION: S,
  SALES_BY_SERVICE_CHANNEL: S,
  SALES_BY_PAYMENT_METHOD: S,
  HOURLY_SALES_ANALYSIS: S,
  SALES_COMPARISON: S,
  SALES_SUMMARY_BY_DATE: S,
  SALES_DETAILS_REPORT: S,
  SALES_BY_CASHIER: S,
  VOID_SALES_REPORT: S,
  REFUND_REPORT: S,
  ORDERS_REPORT: S,
  CANCELLED_ORDERS_REPORT: S,
  DELIVERY_NOTES: S,
  QUOTATIONS: S,

  INVENTORY_VALUATION: I,
  EXPIRING_ITEMS: I,
  LOW_STOCK: I,
  GOODS_RECEIVED: I,
  DELETED_ITEMS: I,
  INVENTORY_ADJUSTMENTS: I,
  STOCK_MOVEMENT_ANALYSIS: I,
  STOCK_AGING: I,
  WASTE_DAMAGE_REPORT: I,
  REORDER_RECOMMENDATIONS: I,

  PAYMENT_REPORT: F,
  PROFIT_LOSS: F,
  PROFIT_MARGIN_BY_PRODUCT: F,
  DAILY_CASH_FLOW: F,
  BUSINESS_POSITION: F,
  CASH_REGISTER_SESSION: F,
  CASH_REGISTER_MOVEMENT_BREAKDOWN: F,
  CASH_REGISTER_SESSION_HISTORY: F,
  MANUAL_JOURNAL_ENTRIES: F,
  SALES_RETURNS_ALLOWANCES: F,
  PURCHASE_RETURNS_ALLOWANCES: F,
  NOTE_REGISTER: F,
  TAX_REVERSAL: F,
  TAX_COMPLIANCE: F,
  LIQUIDITY_MOVEMENTS: F,
  INVOICE_ADJUSTMENTS: F,
  CATEGORY_INTELLIGENCE: F,

  CUSTOMER_PAYMENTS: C,
  CUSTOMER_ACCOUNT_STATEMENT: C,
  TOP_CUSTOMERS: C,
  CUSTOMER_AGING_REPORT: C,
  CUSTOMER_PURCHASE_HISTORY: C,
  AR_LEDGER: C,

  SUPPLIER_COST_ANALYSIS: P,
  PURCHASE_ORDER_SUMMARY: P,
  SUPPLIER_PAYMENT_STATUS: P,
  AP_LEDGER: P,
  SUPPLIER_STATEMENT: P,
  SUPPLIER_AGING: P,

  BANK_TRANSACTIONS: B,
};

/** Report API paths (relative to /api/reports). */
export const REPORT_PATH_PERMISSIONS: Record<string, ReportViewPermission> = {
  '/inventory-valuation': I,
  '/inventory/valuation': I,
  '/inventory/reconciliation': I,
  '/inventory/analytics': I,
  '/inventory/margins': I,
  '/inventory/store-issues': I,
  '/inventory/partner-transfers': I,
  '/inventory-adjustments': I,
  '/low-stock': I,
  '/expiring-items': I,
  '/deleted-items': I,
  '/goods-received': I,
  '/stock-movement-analysis': I,
  '/stock-aging': I,
  '/waste-damage': I,
  '/reorder-recommendations': I,
  '/reorder-dashboard': I,
  '/reorder-dashboard/pdf': I,
  '/reorder-dashboard/csv': I,
  '/demand-forecast/product/:productId': I,
  '/demand-forecast/runs': I,

  '/sales': S,
  '/best-selling': S,
  '/void-sales': S,
  '/refunds': S,
  '/sales-by-category': S,
  '/sales-by-department': S,
  '/department-category-matrix': S,
  '/department-profitability': S,
  '/sales-by-kitchen-station': S,
  '/sales-by-service-channel': S,
  '/sales-by-payment-method': S,
  '/hourly-sales-analysis': S,
  '/sales-comparison': S,
  '/sales-summary-by-date': S,
  '/sales-details': S,
  '/sales-by-cashier': S,
  '/delivery-notes': S,
  '/quotations': S,
  '/orders-report': S,
  '/cancelled-orders': S,
  '/customer-receipts-by-day': S,

  '/profit-loss': F,
  '/payments': F,
  '/profit-margin': F,
  '/daily-cash-flow': F,
  '/business-position': F,
  '/cash-register/session/:sessionId': F,
  '/cash-register/movement-breakdown': F,
  '/cash-register/session-history': F,
  '/manual-journal-entries': F,
  '/sales-returns': F,
  '/purchase-returns': F,
  '/note-register': F,
  '/tax-reversal': F,
  '/tax-compliance/summary': F,
  '/tax-compliance/register': F,
  '/tax-compliance/liability': F,
  '/liquidity-movements': F,
  '/liquidity-movements/balances': F,
  '/liquidity-movements/columns': F,
  '/invoice-adjustments/:invoiceId': F,
  '/category-intelligence': F,
  '/business-performance': F,

  '/customer-payments': C,
  '/customer-account-statement': C,
  '/top-customers': C,
  '/customer-aging': C,
  '/customer-purchase-history': C,
  '/ar-ledger': C,

  '/supplier-cost': P,
  '/purchase-order-summary': P,
  '/supplier-payment-status': P,
  '/ap-ledger': P,
  '/supplier-statement/:supplierId': P,
  '/supplier-aging': P,

  '/bank-transactions': B,
};

/** Categories shown on the /reports hub. Banking reports live on the Banking page. */
export const REPORT_HUB_PERMISSIONS = [S, I, F, P, C] as const;

/** Client report pages. */
export const REPORT_PAGE_PERMISSIONS: Record<string, readonly string[]> = {
  '/reports': REPORT_HUB_PERMISSIONS,
  '/reports/expenses': ['expenses.read', F],
  '/reports/tax-compliance': [F, 'accounting.read'],
  '/reports/liquidity-movements': [F, 'accounting.read'],
  '/reports/sales-analysis': [S],
  '/reports/orders': [S],
  '/reports/business-performance': [F],
  '/reports/reorder': [I],
  '/reports/inventory/valuation': [I],
  '/reports/inventory/reconciliation': [I],
  '/reports/inventory/analytics': [I],
  '/reports/inventory/margins': [I],
  '/reports/inventory/store-issues': [I],
  '/reports/inventory/partner-transfers': [I],
  '/reports/inventory/network': [I],
  '/reports/category-intelligence': [F],
};

/** Extra keys accepted on API paths that other modules embed. */
export const REPORT_PATH_ALTERNATE_PERMISSIONS: Record<string, readonly string[]> = {
  '/customer-aging': ['invoices.read', 'accounting.read'],
  '/tax-compliance/summary': ['accounting.read'],
  '/tax-compliance/register': ['accounting.read'],
  '/tax-compliance/liability': ['accounting.read'],
  '/liquidity-movements': ['accounting.read'],
  '/liquidity-movements/balances': ['accounting.read'],
  '/liquidity-movements/columns': ['accounting.read'],
};

export function reportTypePermission(reportType: string): ReportViewPermission | null {
  return Object.prototype.hasOwnProperty.call(REPORT_TYPE_PERMISSIONS, reportType) ? REPORT_TYPE_PERMISSIONS[reportType] : null;
}

export function reportPathPermissions(path: string): string[] {
  const key = Object.prototype.hasOwnProperty.call(REPORT_PATH_PERMISSIONS, path) ? REPORT_PATH_PERMISSIONS[path] : null;
  if (!key) throw new Error(`No permission mapped for report path ${path}`);
  return [key, ...(REPORT_PATH_ALTERNATE_PERMISSIONS[path] ?? [])];
}

function toSet(permissions: Iterable<string>): ReadonlySet<string> {
  return permissions instanceof Set ? permissions : new Set(permissions);
}

/** Reports whose figures are cost, margin, or valuation. */
export const COST_SENSITIVE_REPORT_TYPES = new Set([
  'DEPARTMENT_PROFITABILITY',
  'INVENTORY_VALUATION',
  'PROFIT_LOSS',
  'PROFIT_MARGIN_BY_PRODUCT',
  'SUPPLIER_COST_ANALYSIS',
  'CATEGORY_INTELLIGENCE',
]);

/** Sales reports an own-sales user may run. Each is scoped to that user on the server. */
export const OWN_SALES_REPORT_TYPES = new Set([
  'SALES_REPORT',
  'BEST_SELLING_PRODUCTS',
  'SALES_BY_CATEGORY',
  'SALES_BY_PAYMENT_METHOD',
  'HOURLY_SALES_ANALYSIS',
  'SALES_SUMMARY_BY_DATE',
  'SALES_DETAILS_REPORT',
  'SALES_BY_CASHIER',
  'VOID_SALES_REPORT',
  'REFUND_REPORT',
]);

export function reportTypeRequiresCostView(reportType: string): boolean {
  return COST_SENSITIVE_REPORT_TYPES.has(reportType);
}

export function reportPathRequiresCostView(path: string): boolean {
  return (
    path === '/inventory-valuation' ||
    path === '/inventory/valuation' ||
    path === '/inventory/margins' ||
    path === '/department-profitability' ||
    path === '/profit-loss' ||
    path === '/profit-margin' ||
    path === '/supplier-cost' ||
    path === '/category-intelligence'
  );
}

const OWN_SALES_REPORT_PATHS = new Set([
  '/sales',
  '/best-selling',
  '/sales-by-category',
  '/sales-by-payment-method',
  '/hourly-sales-analysis',
  '/sales-summary-by-date',
  '/sales-details',
  '/sales-by-cashier',
  '/void-sales',
  '/refunds',
]);

export function canViewReportType(permissions: Iterable<string>, reportType: string): boolean {
  const key = reportTypePermission(reportType);
  const set = toSet(permissions);
  if (key === null || !set.has(key)) return false;
  if (reportTypeRequiresCostView(reportType) && !canViewProductCost(set)) return false;
  if (shouldRestrictSalesToOwnUser(set) && key === 'reports.sales_view' && !OWN_SALES_REPORT_TYPES.has(reportType)) {
    return false;
  }
  return true;
}

export function canViewReportPath(permissions: Iterable<string>, path: string): boolean {
  const set = toSet(permissions);
  if (reportPathRequiresCostView(path) && !canViewProductCost(set)) return false;
  if (shouldRestrictSalesToOwnUser(set) && REPORT_PATH_PERMISSIONS[path] === 'reports.sales_view') {
    return OWN_SALES_REPORT_PATHS.has(path);
  }
  return true;
}

export function canViewReportPage(permissions: Iterable<string>, page: string): boolean {
  const keys = Object.prototype.hasOwnProperty.call(REPORT_PAGE_PERMISSIONS, page) ? REPORT_PAGE_PERMISSIONS[page] : null;
  if (!keys) return false;
  const set = toSet(permissions);
  return keys.some((k) => set.has(k));
}

export function isReportExportFormat(format: unknown): boolean {
  if (Array.isArray(format)) return format.some((f) => isReportExportFormat(String(f)));
  if (typeof format !== 'string') return false;
  const f = format.trim().toLowerCase();
  return f === 'pdf' || f === 'csv' || f === 'xlsx' || f === 'excel';
}
