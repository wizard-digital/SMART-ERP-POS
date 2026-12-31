/**
 * Sales authorization policies — driven only by ticked RBAC permissions.
 */

const SALE_FINANCIAL_FIELDS = [
  'totalCost',
  'profit',
  'profitMargin',
  'totalProfit',
  'total_cost',
  'total_profit',
  'profit_margin',
  'profit_margin_pct',
  'avg_cost_price',
  'giftCost',
  'gift_cost',
] as const;

/** Permissions that grant visibility of cost/margin on sale records */
const FINANCIAL_VIEW_PERMISSIONS = [
  'reports.financial_view',
  'sales.approve',
  'accounting.read',
] as const;

/** Permissions that let a user read sales at all (own sales unless sales.read is held). */
export const SALES_ACCESS_PERMISSIONS = [
  'sales.read',
  'sales.create',
  'pos.create',
  'sales.reprint',
  'orders.pay',
  'restaurant.pay',
] as const;

export function canViewSaleFinancials(
  permissions: Iterable<string>,
  _legacyRole?: string | null
): boolean {
  const keys = new Set(permissions);
  return FINANCIAL_VIEW_PERMISSIONS.some((p) => keys.has(p));
}

/** Strip cost/margin fields when viewer lacks financial visibility permission */
export function sanitizeSaleFinancialFields<T extends Record<string, unknown>>(
  data: T,
  permissions: Iterable<string>,
  legacyRole?: string | null
): Record<string, unknown> {
  if (canViewSaleFinancials(permissions, legacyRole)) {
    return data;
  }
  const sanitized: Record<string, unknown> = { ...data };
  for (const field of SALE_FINANCIAL_FIELDS) {
    delete sanitized[field];
  }
  return sanitized;
}

/**
 * Scope sales list/detail to own records unless sales.read is held.
 */
export function shouldRestrictSalesToOwnUser(
  permissions: Iterable<string>,
  _legacyRole?: string | null
): boolean {
  const keys = new Set(permissions);
  return !keys.has('sales.read');
}

/** Resolve the seller id from camelCase, snake_case, or cashier_id sale rows. */
export function saleOwnerUserId(
  sale:
    | {
        soldBy?: string | null;
        sold_by?: string | null;
        cashierId?: string | null;
        cashier_id?: string | null;
      }
    | null
    | undefined,
): string | null {
  if (!sale) return null;
  const owner = sale.soldBy || sale.sold_by || sale.cashierId || sale.cashier_id;
  return typeof owner === 'string' && owner.length > 0 ? owner : null;
}

/**
 * Cashiers may browse today's sales only — not change the date range to another day.
 * Managers/admins/accountants keep full date filters.
 */
export function shouldLockSalesToBusinessDay(
  permissions: Iterable<string>,
  legacyRole?: string | null
): boolean {
  const keys = new Set(permissions);
  if (keys.has('accounting.read') || keys.has('sales.approve') || keys.has('admin.update')) {
    return false;
  }
  const role = (legacyRole || '').toUpperCase();
  if (role === 'CASHIER') return true;
  // Explicit cashier profile: can sell + read sales, lacks org-wide financial approve
  return (
    keys.has('sales.read') &&
    (keys.has('pos.create') || keys.has('sales.create')) &&
    keys.has('restaurant.pay')
  );
}

/** Complimentary FOC sale — requires both sales.gift and admin.update. */
export function canIssueGiftSale(
  permissions: Iterable<string>,
  _legacyRole?: string | null
): boolean {
  const keys = new Set(permissions);
  return keys.has('sales.gift') && keys.has('admin.update');
}

export function canProcessRefundType(
  refundType: 'REFUND' | 'EXCHANGE',
  permissions: Iterable<string>,
  _legacyRole?: string | null
): boolean {
  const keys = new Set(permissions);
  if (refundType === 'EXCHANGE') {
    return keys.has('sales.exchange') || keys.has('sales.refund');
  }
  return keys.has('sales.refund');
}
