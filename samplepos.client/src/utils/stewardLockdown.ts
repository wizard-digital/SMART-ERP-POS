/**
 * Steward / Distributor lockdown — POS, inventory search, own sales, own reports.
 * Extra Role Management ticks turn lockdown off; ProtectedRoute then applies.
 */

import { SYSTEM_STEWARD_PERMISSION_KEYS } from '../../../shared/authorization/systemRoleGrants';
import { isInactivePermission } from '@shared/authorization/inactivePermissions';
import { canOpenNavPath } from '../authorization/navAccess';

export const STEWARD_HOME_PATH = '/pos';

function permissionSet(permissions?: Iterable<string> | null): Set<string> {
  if (!permissions) return new Set();
  return permissions instanceof Set ? permissions : new Set(permissions);
}

export function isStewardLockdownActive(input: {
  permissions?: Iterable<string> | null;
}): boolean {
  const perms = permissionSet(input.permissions);
  if (perms.size === 0) return false;
  if (!perms.has('pos.create') || !perms.has('inventory.read')) return false;
  if (perms.has('sales.read') || perms.has('inventory.cost_view')) return false;
  const defaults = new Set<string>(SYSTEM_STEWARD_PERMISSION_KEYS);
  for (const key of perms) {
    if (!defaults.has(key) && !isInactivePermission(key)) return false;
  }
  return true;
}

export function isStewardAllowedPath(pathname: string): boolean {
  if (pathname === '/pos' || pathname.startsWith('/pos/')) return true;
  if (pathname === '/inventory' || pathname === '/inventory/stock-levels') return true;
  if (pathname === '/inventory/products' || pathname.startsWith('/inventory/products/')) return true;
  if (pathname === '/inventory/barcode-lookup') return true;
  if (pathname === '/sales' || pathname.startsWith('/sales/')) return true;
  if (pathname === '/orders-queue' || pathname.startsWith('/orders/')) return true;
  if (pathname === '/customers' || pathname.startsWith('/customers/')) return true;
  if (pathname === '/reports' || pathname.startsWith('/reports/')) return true;
  if (pathname === '/settings/security') return true;
  if (pathname === '/settings/notifications') return true;
  if (pathname === '/my/quick-login') return true;
  return false;
}

export interface StewardNavItem {
  name: string;
  path: string;
  icon: string;
}

export const STEWARD_NAV_ITEMS: StewardNavItem[] = [
  { name: 'Point of Sale', path: '/pos', icon: '🛒' },
  { name: 'Orders Queue', path: '/orders-queue', icon: '📋' },
  { name: 'Inventory', path: '/inventory/stock-levels', icon: '📦' },
  { name: 'My Sales', path: '/sales', icon: '💰' },
  { name: 'Customers', path: '/customers', icon: '👥' },
  { name: 'My Reports', path: '/reports', icon: '📈' },
];

export function resolveStewardNavItems(
  permissions?: Iterable<string> | null,
): StewardNavItem[] {
  const perms = permissionSet(permissions);
  return STEWARD_NAV_ITEMS.filter((item) => canOpenNavPath(perms, item.path) && isStewardAllowedPath(item.path));
}

export function stewardDashboardRedirect(input: {
  permissions?: Iterable<string> | null;
}): string | null {
  if (!isStewardLockdownActive(input)) return null;
  return canOpenNavPath(input.permissions, STEWARD_HOME_PATH) ? STEWARD_HOME_PATH : null;
}
