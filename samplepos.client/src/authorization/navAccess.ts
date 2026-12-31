import {
  ACCOUNTING_PERIOD_READ_PERMISSIONS,
  CHART_OF_ACCOUNTS_READ_PERMISSIONS,
  INVOICE_READ_PERMISSIONS,
  JE_APPROVAL_PERMISSIONS,
  KITCHEN_PRODUCTION_PERMISSIONS,
  POS_ACCESS_PERMISSIONS,
  PRICING_READ_PERMISSIONS,
  RECONCILIATION_PERMISSIONS,
  RESTAURANT_FLOOR_PERMISSIONS,
  ROLE_MANAGEMENT_PERMISSIONS,
  SETTINGS_PAGE_PERMISSIONS,
} from '@shared/authorization/accessGroups';
import { INTERNAL_SUPPLY_ACCESS_PERMISSIONS, INTERNAL_SUPPLY_ISSUE_PERMISSIONS } from '@shared/domain/internalSupplyWorkbenchSsot';
import { REPORT_HUB_PERMISSIONS, REPORT_PAGE_PERMISSIONS } from '@shared/authorization/reportPermissions';
import { SALES_ACCESS_PERMISSIONS } from '@shared/authorization/salesPolicy';

/** Permissions that unlock each main navigation destination. Mirrors App routes. */
export const NAV_PATH_PERMISSIONS: Record<string, readonly string[]> = {
  ...REPORT_PAGE_PERMISSIONS,
  '/pos': POS_ACCESS_PERMISSIONS,
  '/restaurant': RESTAURANT_FLOOR_PERMISSIONS,
  '/restaurant/kitchen': ['restaurant.kitchen'],
  '/restaurant/stations': ['restaurant.manage'],
  '/restaurant/printer-diagnostics': ['restaurant.manage'],
  '/restaurant/recipes': ['restaurant.manage'],
  '/restaurant/order-tags': ['restaurant.manage'],
  '/kitchen': KITCHEN_PRODUCTION_PERMISSIONS,
  '/orders-queue': ['orders.read', 'orders.pay'],
  '/inventory': ['inventory.read'],
  '/inventory/stock-levels': ['inventory.read'],
  '/inventory/stock-movements': ['inventory.read'],
  '/inventory/quarantine': ['inventory.read'],
  '/inventory/products': ['inventory.read'],
  '/inventory/purchase-orders': ['purchasing.read'],
  '/inventory/goods-receipts': ['purchasing.read'],
  '/customers': ['customers.read'],
  '/suppliers': ['suppliers.read'],
  '/sales': [...SALES_ACCESS_PERMISSIONS],
  '/sales/targets': ['targets.manage', 'targets.approve'],
  '/invoices': INVOICE_READ_PERMISSIONS,
  '/quotations': ['quotations.read'],
  '/crm': ['crm.read'],
  '/hr': ['hr.read'],
  '/distribution/sales-orders': ['distribution.read'],
  '/delivery': ['delivery.read'],
  '/delivery-notes': ['delivery.read'],
  '/expenses': ['expenses.read', 'expenses.create'],
  '/pricing': PRICING_READ_PERMISSIONS,
  '/accounting': ['accounting.read'],
  '/accounting/dashboard': ['accounting.read'],
  '/accounting/chart-of-accounts': CHART_OF_ACCOUNTS_READ_PERMISSIONS,
  '/accounting/general-ledger': ['accounting.read'],
  '/accounting/trial-balance': ['accounting.read'],
  '/accounting/expenses': ['expenses.read'],
  '/accounting/expense-categories': ['expenses.read'],
  '/accounting/supplier-payments': ['accounting.read'],
  '/accounting/customer-payments': ['customers.read'],
  '/accounting/credit-debit-notes': ['accounting.read'],
  '/accounting/balance-sheet': ['accounting.read'],
  '/accounting/financial-statements': ['accounting.read'],
  '/accounting/profit-loss': ['accounting.read'],
  '/accounting/banking': ['banking.read'],
  '/accounting/reconciliation': RECONCILIATION_PERMISSIONS,
  '/accounting/journal-entries': ['accounting.read'],
  '/accounting/periods': ACCOUNTING_PERIOD_READ_PERMISSIONS,
  '/accounting/cost-centers': ['accounting.read'],
  '/accounting/grir-clearing': ['accounting.read'],
  '/accounting/down-payment-clearing': ['accounting.post', 'accounting.read'],
  '/accounting/dunning': ['accounting.read'],
  '/accounting/withholding-tax': ['accounting.read'],
  '/accounting/vat-remittance': ['accounting.read'],
  '/accounting/bad-debt': ['accounting.read'],
  '/accounting/assets': ['accounting.read'],
  '/accounting/je-approval': JE_APPROVAL_PERMISSIONS,
  '/accounting/payment-program': ['accounting.read'],
  '/accounting/multi-currency': ['accounting.read'],
  '/accounting/ownership': ['ownership.read'],
  '/accounting/fiscal-year-close': ['accounting.read'],
  '/accounting/gl-reconciliation': ['accounting.reconcile', 'accounting.read'],
  '/accounting/tax-engine': ['accounting.read'],
  '/accounting/currency-revaluation': ['accounting.read'],
  '/accounting/financial-diagnostics': RECONCILIATION_PERMISSIONS,
  '/accounting/gl-integrity': ['accounting.manage'],
  '/accounting/aged-balances': ['accounting.read'],
  '/reports': REPORT_HUB_PERMISSIONS,
  '/import': ['inventory.import'],
  '/settings': SETTINGS_PAGE_PERMISSIONS,
  '/admin/roles': ROLE_MANAGEMENT_PERMISSIONS,
  '/admin/audit-trail': ['system.audit_read'],
  '/admin/data-management': ['admin.delete'],
};

const OPEN_PATHS = new Set(['/dashboard', '/my/quick-login', '/settings/security', '/settings/notifications']);

export function navPermissions(path: string): string[] {
  return [...(NAV_PATH_PERMISSIONS[path] ?? [])];
}

/** Accounting sections that stand on their own when accounting.read is absent. */
const ACCOUNTING_SECTIONS = [
  '/accounting/banking',
  '/accounting/ownership',
  '/accounting/chart-of-accounts',
  '/accounting/periods',
  '/accounting/je-approval',
  '/accounting/reconciliation',
  '/accounting/down-payment-clearing',
  '/accounting/gl-reconciliation',
  '/accounting/gl-integrity',
] as const;

/** Landing page for the Accounting menu entry, or null when the user has none. */
export function accountingEntryPath(permissions: ReadonlySet<string> | null | undefined): string | null {
  if (!permissions) return null;
  if (permissions.has('accounting.read')) return '/accounting';
  return ACCOUNTING_SECTIONS.find((path) => canOpenNavPath(permissions, path)) ?? null;
}

/** Destinations reached from inside pages that have no menu entry of their own. */
export const LINK_PATH_PERMISSIONS: Record<string, readonly string[]> = {
  '/accounting/reconciliation/suppliers': RECONCILIATION_PERMISSIONS,
  '/accounting/reconciliation/customers': RECONCILIATION_PERMISSIONS,
  '/accounting/reconciliation/inventory': RECONCILIATION_PERMISSIONS,
  '/accounting/reconciliation/banking': RECONCILIATION_PERMISSIONS,
  '/accounting/reconciliation/ledger': RECONCILIATION_PERMISSIONS,
  '/accounting/reconciliation/period-close': RECONCILIATION_PERMISSIONS,
  '/inventory/batches': ['inventory.read'],
  '/inventory/adjustments': ['inventory.adjust', 'inventory.approve'],
  '/inventory/internal-supply/requests': INTERNAL_SUPPLY_ACCESS_PERMISSIONS,
  '/inventory/internal-supply/fulfill': INTERNAL_SUPPLY_ACCESS_PERMISSIONS,
  '/inventory/internal-supply/issue': INTERNAL_SUPPLY_ACCESS_PERMISSIONS,
  '/kitchen/production': KITCHEN_PRODUCTION_PERMISSIONS,
  '/kitchen/buffet-sessions': KITCHEN_PRODUCTION_PERMISSIONS,
  '/kitchen/waste': KITCHEN_PRODUCTION_PERMISSIONS,
  '/kitchen/store-issues': INTERNAL_SUPPLY_ISSUE_PERMISSIONS,
  '/kitchen/analytics': ['kitchen.production.read'],
};

const LINK_PATH_PREREQUISITES: Record<string, readonly string[]> = {
  '/inventory/adjustments': ['inventory.read'],
};

/**
 * Whether an in-page link leads somewhere the user may open.
 * Paths outside the known maps are left to their route guard.
 */
export function isLinkPermitted(permissions: ReadonlySet<string> | null | undefined, path: string): boolean {
  const clean = path.split('?')[0];
  const keys = NAV_PATH_PERMISSIONS[clean] ?? LINK_PATH_PERMISSIONS[clean];
  if (!keys) return true;
  if (!permissions) return false;
  if (LINK_PATH_PREREQUISITES[clean]?.some((key) => !permissions.has(key))) return false;
  return keys.some((key) => permissions.has(key));
}

/** Whether the user may open a navigation destination. Unknown paths are denied. */
export function canOpenNavPath(permissions: Iterable<string> | null | undefined, path: string): boolean {
  const clean = path.split('?')[0];
  if (OPEN_PATHS.has(clean)) return true;
  const keys = NAV_PATH_PERMISSIONS[clean];
  if (!keys || !permissions) return false;
  const set = permissions instanceof Set ? permissions : new Set(permissions);
  return keys.some((key) => set.has(key));
}
