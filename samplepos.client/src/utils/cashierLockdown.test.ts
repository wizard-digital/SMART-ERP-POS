import { describe, expect, it } from 'vitest';
import { SYSTEM_CASHIER_PERMISSION_KEYS } from '../../../shared/authorization/systemRoleGrants';
import {
  CASHIER_NAV_ITEMS,
  cashierDashboardRedirect,
  resolvePostLoginPath,
  isCashierAllowedPath,
  isCashierLockdownActive,
  resolveCashierHomePath,
  resolveCashierNavItems,
} from './cashierLockdown';

describe('cashierLockdown', () => {
  it('allows the orders queue path for cashier workflow', () => {
    expect(isCashierAllowedPath('/orders-queue')).toBe(true);
  });

  it('allows cashier payment routes', () => {
    expect(isCashierAllowedPath('/orders/123/pay')).toBe(true);
  });

  it('allows own password page without opening the rest of settings', () => {
    expect(isCashierAllowedPath('/settings/security')).toBe(true);
    expect(isCashierAllowedPath('/settings')).toBe(false);
    expect(isCashierAllowedPath('/settings/security', { restaurantEnabled: true })).toBe(true);
  });

  it('allows inventory browse but keeps warehouse routes blocked', () => {
    expect(isCashierAllowedPath('/inventory')).toBe(true);
    expect(isCashierAllowedPath('/inventory/stock-levels')).toBe(true);
    expect(isCashierAllowedPath('/inventory/store-network')).toBe(false);
    expect(isCashierAllowedPath('/inventory/store-transfers')).toBe(false);
  });

  const PLAN = ['pos', 'sales', 'customers', 'inventory', 'restaurant'];

  it('includes orders queue and inventory in cashier navigation', () => {
    expect(CASHIER_NAV_ITEMS.some((item) => item.path === '/orders-queue')).toBe(true);
    expect(CASHIER_NAV_ITEMS.some((item) => item.path.includes('/inventory'))).toBe(true);
    expect(
      resolveCashierNavItems(true, SYSTEM_CASHIER_PERMISSION_KEYS, PLAN).some((item) => item.path.includes('/inventory')),
    ).toBe(true);
  });

  it('nav is fail-closed: no plan features means no plan-gated items', () => {
    expect(resolveCashierNavItems(true)).toEqual([]);
    expect(resolveCashierNavItems(false, SYSTEM_CASHIER_PERMISSION_KEYS, ['pos']).map((i) => i.path)).toEqual([
      '/pos',
      '/orders-queue',
    ]);
  });

  it('restaurant mode: cashier uses Restaurant FOH instead of retail POS', () => {
    expect(resolveCashierHomePath(true)).toBe('/restaurant');
    expect(resolveCashierNavItems(true, SYSTEM_CASHIER_PERMISSION_KEYS, PLAN)[0]?.path).toBe('/restaurant');
    expect(resolveCashierNavItems(true, SYSTEM_CASHIER_PERMISSION_KEYS, PLAN).some((i) => i.path === '/pos')).toBe(false);
    expect(isCashierAllowedPath('/pos', { restaurantEnabled: true })).toBe(false);
    expect(isCashierAllowedPath('/restaurant', { restaurantEnabled: true })).toBe(true);
  });

  it('nav hides destinations whose permission is unticked', () => {
    expect(resolveCashierNavItems(false, [], PLAN)).toEqual([]);
    const paths = resolveCashierNavItems(false, ['pos.read', 'sales.read'], PLAN).map((i) => i.path);
    expect(paths).toEqual(['/pos', '/sales']);
  });

  it('lockdown is off when the cashier home is not permitted', () => {
    expect(
      isCashierLockdownActive({ role: 'CASHIER', permissions: ['sales.read'], restaurantEnabled: false }),
    ).toBe(false);
  });

  const FULL_PLAN = [...PLAN, 'expenses', 'reports', 'distribution', 'quotations'];

  it.each([false, true])('every cashier nav item opens when restaurant mode is %s', (restaurantEnabled) => {
    const permissions = SYSTEM_CASHIER_PERMISSION_KEYS;
    const items = resolveCashierNavItems(restaurantEnabled, permissions, FULL_PLAN);
    expect(items.length).toBeGreaterThan(5);
    expect(items.filter((i) => !isCashierAllowedPath(i.path, { restaurantEnabled, permissions }))).toEqual([]);
    expect(items.some((i) => i.path === '/restaurant/kitchen')).toBe(restaurantEnabled);
  });

  it('opens personal notification settings, including with a query string', () => {
    const permissions = SYSTEM_CASHIER_PERMISSION_KEYS;
    expect(isCashierAllowedPath('/settings/notifications')).toBe(true);
    expect(resolvePostLoginPath({ role: 'CASHIER', permissions }, '/settings/notifications?nid=1')).toBe('/settings/notifications?nid=1');
    expect(resolvePostLoginPath({ role: 'CASHIER', permissions }, '/settings?tab=users')).toBe('/pos');
  });

  it('keeps the cashier landing but lets elevated cashiers open Dashboard', () => {
    const base = [...SYSTEM_CASHIER_PERMISSION_KEYS];
    const elevated = [...base, 'system.audit_read'];
    expect(cashierDashboardRedirect({ role: 'CASHIER', permissions: base, restaurantEnabled: false })).toBe('/pos');
    expect(cashierDashboardRedirect({ role: 'CASHIER', permissions: elevated, restaurantEnabled: false })).toBeNull();
    expect(resolvePostLoginPath({ role: 'CASHIER', permissions: elevated, restaurantEnabled: false })).toBe('/pos');
    expect(resolvePostLoginPath({ role: 'CASHIER', permissions: ['sales.read'], restaurantEnabled: false })).toBe('/dashboard');
  });

  it('lockdown active only for default cashier grant set', () => {
    expect(
      isCashierLockdownActive({
        role: 'CASHIER',
        permissions: SYSTEM_CASHIER_PERMISSION_KEYS,
      }),
    ).toBe(true);
    expect(
      isCashierLockdownActive({
        role: 'CASHIER',
        permissions: [...SYSTEM_CASHIER_PERMISSION_KEYS, 'banking.read'],
      }),
    ).toBe(false);
  });
});
