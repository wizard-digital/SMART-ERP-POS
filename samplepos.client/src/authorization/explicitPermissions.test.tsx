import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as groups from '@shared/authorization/accessGroups';
import { REPORT_PAGE_PERMISSIONS } from '@shared/authorization/reportPermissions';
import * as warehouse from '@shared/utils/warehouseRbac';
import * as supply from '@shared/domain/internalSupplyWorkbenchSsot';
import { INACTIVE_PERMISSION_KEYS } from '@shared/authorization/inactivePermissions';

const session = vi.hoisted(() => ({
  user: { id: 'u1', email: 'a@b.c', fullName: 'A', role: 'ADMIN' },
  permissions: new Set<string>(),
}));

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true, isLoading: false, rbacRoleNames: [], ...session }),
}));
vi.mock('../hooks/useRestaurantEnabled', () => ({
  useRestaurantModeForRouting: () => ({ restaurantEnabled: false, isReady: true }),
}));
vi.mock('../components/auth/FeatureGate', () => ({
  FeatureGate: ({ children }: { children: ReactNode }) => children,
}));

import { ProtectedRoute } from '../components/auth/ProtectedRoute';
import { Can } from './Can';
import { accountingEntryPath, canOpenNavPath, isLinkPermitted, LINK_PATH_PERMISSIONS, NAV_PATH_PERMISSIONS } from './navAccess';
import { PermittedLink } from './PermittedLink';
import { resolvePermittedNotificationPath } from '../lib/notificationNavigation';
import { resolveSettingsTab, SETTINGS_TABS, visibleSettingsTabs } from './settingsAccess';
import { SessionPermissionsContext, useQueryPermitted } from './sessionPermissions';
import {
  canOpenInventoryPath,
  filterInventoryNavByPermissions,
  filterInventoryNavByTenantFlags,
  isInventoryPrimaryNavActive,
  resolveStoreNetworkEntry,
  INVENTORY_MORE_NAV,
  INVENTORY_PRIMARY_NAV,
  STORE_NETWORK_NAV,
} from '../components/inventory/inventoryNavConfig';
import { ExpiryAutomationPanel } from '../components/inventory/ExpiryAutomationPanel';
import ReceiptPrintingSettings from '../pages/settings/tabs/ReceiptPrintingSettings';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel: string) => readFileSync(resolve(root, rel), 'utf8');

function routeGuard(path: string): string[] | null {
  const app = src('App.tsx');
  const at = app.indexOf(`path="${path}"`);
  if (at < 0) return null;
  const rest = app.slice(at);
  const next = rest.indexOf('<Route', 1);
  const chunk = rest.slice(0, next < 0 ? undefined : next);
  const m = chunk.match(/requiredPermissions=\{\[([\s\S]*?)\]\}/);
  if (!m) return [];
  const body = m[1];
  const report = body.match(/REPORT_PAGE_PERMISSIONS\['([^']+)'\]/);
  if (report) return [...REPORT_PAGE_PERMISSIONS[report[1]]];
  const spread = body.match(/\.\.\.(\w+)/);
  if (spread) return [...({ ...groups, ...warehouse, ...supply } as unknown as Record<string, readonly string[]>)[spread[1]]];
  return [...body.matchAll(/'([^']+)'/g)].map((x) => x[1]);
}

const render = (node: ReactNode) => renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>);

beforeEach(() => {
  session.user = { id: 'u1', email: 'a@b.c', fullName: 'A', role: 'ADMIN' };
  session.permissions = new Set();
});

describe('explicit permissions on the client', () => {
  it('navigation uses the same permissions as the routes it opens', () => {
    for (const [path, keys] of Object.entries(NAV_PATH_PERMISSIONS)) {
      if (path === '/sales/targets' || path === '/pricing') continue;
      const guard = routeGuard(path);
      if (guard === null) throw new Error(`No route for ${path}`);
      expect({ path, keys: [...keys].sort() }).toEqual({ path, keys: [...guard].sort() });
    }
    expect(NAV_PATH_PERMISSIONS['/pricing']).toEqual(routeGuard('/pricing/price-groups'));
  });

  it('every filtered navigation destination is mapped', () => {
    for (const file of [
      'components/AccountingLayout.tsx',
      'components/financial-workspace/ReportsLauncher.tsx',
      'utils/cashierLockdown.ts',
    ]) {
      const paths = [...src(file).matchAll(/path: '(\/[^']*)'/g)].map((m) => m[1]);
      expect(paths.length).toBeGreaterThan(0);
      expect(paths.filter((p) => !NAV_PATH_PERMISSIONS[p])).toEqual([]);
    }
  });

  it('opens pages and shows controls only for ticked permissions', () => {
    const page = (
      <ProtectedRoute requiredPermissions={['sales.read']}>
        <span>page</span>
      </ProtectedRoute>
    );
    const control = (
      <Can permission="reports.export">
        <button>export</button>
      </Can>
    );
    expect(render(page)).not.toContain('page');
    expect(render(control)).not.toContain('export');
    expect(canOpenNavPath(session.permissions, '/sales')).toBe(false);

    session.permissions = new Set(['sales.read', 'reports.export']);
    expect(render(page)).toContain('page');
    expect(render(control)).toContain('export');
    expect(canOpenNavPath(session.permissions, '/sales?x=1')).toBe(true);
    expect(canOpenNavPath(session.permissions, '/inventory')).toBe(false);
    expect(canOpenNavPath(session.permissions, '/unknown')).toBe(false);
  });

  it('inventory tabs never lead to a route that refuses the same permissions', () => {
    for (const tab of [...INVENTORY_PRIMARY_NAV, ...INVENTORY_MORE_NAV, ...STORE_NETWORK_NAV]) {
      const path = tab.path.startsWith('/inventory/internal-supply')
        ? '/inventory/internal-supply'
        : tab.path.startsWith('/inventory/goods-receipts')
          ? '/inventory/goods-receipts'
          : tab.path;
      const guard = routeGuard(path);
      if (guard === null) throw new Error(`No route for ${tab.path}`);
      const keys = [...(tab.requiredPermissions ?? [])];
      expect(keys.length).toBeGreaterThan(0);
      expect({ path: tab.path, refused: keys.filter((k) => !guard.includes(k)) }).toEqual({ path: tab.path, refused: [] });
    }
    const flags = { isMultistoreEnabled: true, restaurantEnabled: false, requisitionEngineEnabled: true, internalIssueEngineEnabled: true };
    const sections = filterInventoryNavByTenantFlags(STORE_NETWORK_NAV, flags);
    const issuer = new Set(['inventory.adjust']);
    const entry = filterInventoryNavByPermissions(resolveStoreNetworkEntry(INVENTORY_PRIMARY_NAV, sections, issuer), issuer).find((t) => t.id === 'store-network');
    expect(entry?.path).toBe('/inventory/internal-supply/requests');
    expect(isInventoryPrimaryNavActive('/inventory/internal-supply/issue', entry!)).toBe(true);
    const clerk = new Set(['inventory.read', 'inventory.transfer.receive']);
    expect(resolveStoreNetworkEntry(INVENTORY_PRIMARY_NAV, sections, clerk).find((t) => t.id === 'store-network')?.path).toBe('/inventory/store-network/stores');
    const buyer = new Set(['purchasing.read']);
    expect(filterInventoryNavByPermissions(resolveStoreNetworkEntry(INVENTORY_PRIMARY_NAV, sections, buyer), buyer).map((t) => t.id)).not.toContain('store-network');

    session.permissions = new Set(['inventory.read']);
    expect(canOpenInventoryPath(session.permissions, '/inventory/stock-levels')).toBe(true);
    for (const path of ['/inventory/purchase-orders', '/inventory/store-transfers', '/inventory/adjustments', '/inventory/store-network/stores']) {
      expect(canOpenInventoryPath(session.permissions, path)).toBe(false);
    }
    for (const key of ['inventory.adjust', 'inventory.approve']) {
      expect(canOpenInventoryPath(new Set([key]), '/inventory/adjustments')).toBe(false);
      expect(isLinkPermitted(new Set([key]), '/inventory/adjustments')).toBe(false);
      expect(canOpenInventoryPath(new Set([key, 'inventory.read']), '/inventory/adjustments')).toBe(true);
      expect(isLinkPermitted(new Set([key, 'inventory.read']), '/inventory/adjustments')).toBe(true);
    }
    expect(src('App.tsx')).toMatch(/path="\/inventory\/adjustments"[\s\S]{0,400}requiredPermissions=\{\['inventory\.read'\]\}/);
  });

  it('every gating key in the client is an active catalog permission', () => {
    const catalog = new Set(
      [
        ...src('../../shared/sql/672_rbac_explicit_permissions.sql').matchAll(/\('([a-z_.]+)', '[a-z_]+'/g),
        ...src('../../shared/sql/674_rbac_steward_distributor.sql').matchAll(/\('([a-z_.]+)', '[a-z_]+'/g),
      ].map((m) => m[1]),
    );
    const inactive = new Set<string>(INACTIVE_PERMISSION_KEYS);
    const files: string[] = [];
    const walk = (rel: string) => {
      for (const entry of readdirSync(resolve(root, rel), { withFileTypes: true })) {
        const child = `${rel}/${entry.name}`;
        if (entry.isDirectory()) walk(child);
        else if (child.endsWith('.tsx') && !child.includes('.test.')) files.push(child);
      }
    };
    walk('pages');
    walk('components');
    walk('authorization');
    files.push('App.tsx');
    const invalid: string[] = [];
    let seen = 0;
    for (const file of files) {
      const text = src(file);
      const keys = [...text.matchAll(/permission="([^"]*)"|(?:useHasPermission|useBackendPermission)\('([^']+)'\)/g)].map((m) => m[1] ?? m[2]);
      for (const list of text.matchAll(/(?:anyOf=\{\[|useHas\w+Permission\(\[|useCanAccess\(\s*(?:\[\]|undefined),\s*\[|requiredPermissions=\{\[)([^\]]*)\]/g)) {
        keys.push(...[...list[1].matchAll(/'([a-z_]+\.[a-z_.]+)'/g)].map((m) => m[1]));
      }
      for (const key of keys) {
        if (key === '...') continue;
        seen++;
        if (!catalog.has(key) || inactive.has(key)) invalid.push(`${file}: ${key}`);
      }
    }
    expect(seen).toBeGreaterThan(300);
    expect(invalid).toEqual([]);
  });

  it('shows settings and operational controls only to users who may change them', () => {
    const noop = () => undefined;
    const expiry = <ExpiryAutomationPanel enabled onChange={noop} onPreview={noop} onRun={noop} isSaving={false} isRunning={false} />;
    session.permissions = new Set(['inventory.read', 'system.read']);
    expect(render(expiry)).toContain('disabled');
    expect(render(expiry)).not.toContain('Move expired now');
    session.permissions = new Set(['admin.update', 'inventory.manage']);
    expect(render(expiry)).not.toMatch(/<input[^>]*disabled/);
    expect(render(expiry)).toContain('Move expired now');

    const settings = { receiptPrinterEnabled: false, receiptPaperWidth: '80mm' } as unknown as Parameters<typeof ReceiptPrintingSettings>[0]['settings'];
    const receipt = <ReceiptPrintingSettings settings={settings} onSave={noop} isSaving={false} />;
    session.permissions = new Set(['system.read']);
    expect(render(receipt)).toContain('data-edit-scope="read"');
    expect(render(receipt)).not.toContain('Save Receipt Settings');
    session.permissions = new Set(['admin.update']);
    expect(render(receipt)).toContain('data-edit-scope="edit"');
    expect(render(receipt)).toContain('Save Receipt Settings');

    const both = <Can allOf={[...groups.GL_REPAIR_PERMISSIONS]}><button>repair</button></Can>;
    session.permissions = new Set(['accounting.update']);
    expect(render(both)).not.toContain('repair');
    session.permissions = new Set(['accounting.update', 'system.read']);
    expect(render(both)).toContain('repair');
  });

  it('opens Settings only for the tabs a user is granted', () => {
    const shown = (...keys: string[]) => {
      const tabs = visibleSettingsTabs(new Set(keys));
      return SETTINGS_TABS.filter((tab) => tabs[tab]);
    };
    for (const key of groups.SETTINGS_PAGE_PERMISSIONS) {
      const tabs = visibleSettingsTabs(new Set([key]));
      expect({ key, tab: resolveSettingsTab('invoice', tabs) !== null }).toEqual({ key, tab: true });
    }
    expect(shown('settings.read', 'pos.read')).toEqual([]);
    expect(shown('system.users_read')).toEqual(['users']);
    expect(shown('sales_departments.manage')).toEqual(['sales-departments']);
    expect(shown('settings.update', 'system.trading_partners')).toEqual(['branding', 'notifications', 'partners']);
    expect(shown('admin.read')).toEqual(['data']);
    expect(shown('system.read')).toEqual(['invoice', 'company', 'system', 'branding', 'printing', 'notifications', 'offline']);
    expect(resolveSettingsTab('users', visibleSettingsTabs(new Set(['system.read', 'system.users_read'])))).toBe('users');
    expect(resolveSettingsTab('system', visibleSettingsTabs(new Set(['system.users_read'])))).toBe('users');
  });

  it('points Accounting at a section the user can open', () => {
    expect(accountingEntryPath(new Set(['customers.read', 'expenses.read', 'reports.financial_view']))).toBeNull();
    expect(accountingEntryPath(new Set(['accounting.read', 'banking.read']))).toBe('/accounting');
    for (const key of ['banking.read', 'ownership.read', 'accounting.chart_manage', 'accounting.period_manage', 'accounting.post', 'accounting.manage']) {
      const path = accountingEntryPath(new Set([key]));
      expect({ key, allowed: !!path && routeGuard(path)!.includes(key) }).toEqual({ key, allowed: true });
    }
  });

  it('opens reconciliation only for users who may load it', () => {
    const paths = Object.keys(LINK_PATH_PERMISSIONS).filter((p) => p.startsWith('/accounting/reconciliation/'));
    expect(paths).toHaveLength(6);
    for (const path of ['/accounting/reconciliation', '/accounting/financial-diagnostics', ...paths]) {
      expect({ path, keys: routeGuard(path) }).toEqual({ path, keys: ['accounting.reconcile'] });
    }
    expect(canOpenNavPath(new Set(['accounting.read', 'system.audit_read', 'accounting.manage']), '/accounting/reconciliation')).toBe(false);
    expect(accountingEntryPath(new Set(['accounting.reconcile']))).toBe('/accounting/reconciliation');
  });

  it('offers in-page links only to destinations the user may open', () => {
    for (const [path, keys] of Object.entries(LINK_PATH_PERMISSIONS)) {
      const route = path.startsWith('/inventory/internal-supply') ? '/inventory/internal-supply' : path;
      expect({ path, keys: [...keys].sort() }).toEqual({ path, keys: [...routeGuard(route)!].sort() });
    }
    const link = <PermittedLink to="/accounting/general-ledger?account=1010" fallback={<span>plain</span>}>ledger</PermittedLink>;
    session.permissions = new Set(['accounting.reconcile']);
    expect(render(link)).toBe('<span>plain</span>');
    session.permissions = new Set(['accounting.read']);
    expect(render(link)).toContain('href="/accounting/general-ledger?account=1010"');
    expect(isLinkPermitted(new Set(), '/customers/abc')).toBe(true);
  });

  it('sends notifications to a page the recipient may open', () => {
    const go = (path: string, ...keys: string[]) => resolvePermittedNotificationPath(path, new Set(keys));
    expect(go('/accounting/gl-integrity', 'accounting.read', 'accounting.manage')).toBe('/accounting/gl-integrity');
    expect(go('/accounting/gl-integrity', 'accounting.read', 'accounting.reconcile')).toBe('/accounting/financial-diagnostics');
    expect(go('/accounting/gl-integrity', 'accounting.read')).toBe('/accounting');
    expect(go('/accounting/reconciliation/period-close', 'accounting.read')).toBe('/accounting/periods');
    expect(go('/accounting/credit-debit-notes', 'customers.read')).toBe('/customers');
    expect(go('/inventory/internal-supply/requests', 'inventory.read')).toBe('/inventory');
    expect(go('/settings?tab=users', 'system.users_update')).toBe('/settings/notifications');
    expect(go('/settings?tab=users', 'system.users_update', 'system.users_read')).toBe('/settings?tab=users');
    expect(go('/sales', 'sales.approve')).toBe('/settings/notifications');
    expect(go('/customers/abc', 'customers.read')).toBe('/customers/abc');
    expect(go('https://evil.example', 'sales.read')).toBe('/settings/notifications');
    expect(resolvePermittedNotificationPath('/sales', new Set())).toBe('/sales');
  });

  it('gates data queries on the session permissions', () => {
    const Probe = () => <span>{useQueryPermitted(['customers.read']) ? 'on' : 'off'}</span>;
    expect(render(<Probe />)).toContain('on');
    expect(
      render(
        <SessionPermissionsContext.Provider value={new Set(['pos.read'])}>
          <Probe />
        </SessionPermissionsContext.Provider>,
      ),
    ).toContain('off');
    expect(
      render(
        <SessionPermissionsContext.Provider value={new Set(['customers.read'])}>
          <Probe />
        </SessionPermissionsContext.Provider>,
      ),
    ).toContain('on');
  });
});
