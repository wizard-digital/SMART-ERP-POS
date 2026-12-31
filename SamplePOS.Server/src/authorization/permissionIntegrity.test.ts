import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getAllPermissions, isValidPermissionKey } from '../rbac/permissions.js';
import * as groups from '@shared/authorization/accessGroups.js';
import {
  REPORT_PAGE_PERMISSIONS,
  REPORT_PATH_ALTERNATE_PERMISSIONS,
  REPORT_PATH_PERMISSIONS,
  REPORT_PAGE_PERMISSIONS,
  REPORT_TYPE_PERMISSIONS,
} from '@shared/authorization/reportPermissions.js';
import { INACTIVE_PERMISSION_KEYS } from '@shared/authorization/inactivePermissions.js';
import { DOCUMENT_TYPE_PERMISSIONS, ENTITY_FLOW_PERMISSIONS } from '@shared/authorization/documentPolicy.js';
import { STORE_LOCATION_LOOKUP_PERMISSIONS } from '@shared/utils/warehouseRbac.js';
import { TRANSFER_PERMISSION_KEYS } from '@shared/types/transferWorkflow.js';
import { INTERNAL_SUPPLY_ACCESS_PERMISSIONS, INTERNAL_SUPPLY_ISSUE_PERMISSIONS } from '@shared/domain/internalSupplyWorkbenchSsot.js';

import {
  INVENTORY_POLICY_SETTING_KEYS,
  normalizeSystemSettings,
  OPERATIONAL_SETTING_KEYS,
  pickSettings,
  type SystemSettingsDbRow,
} from '@shared/types/systemSettings.js';

const repo = (rel: string) => readFileSync(resolve(process.cwd(), '..', rel), 'utf8');

describe('permission integrity', () => {
  it('narrow settings endpoints expose only their listed fields', () => {
    const settings = normalizeSystemSettings({ is_multistore_enabled: true } as unknown as SystemSettingsDbRow);
    const operational = pickSettings(settings, OPERATIONAL_SETTING_KEYS);
    expect(Object.keys(operational)).toEqual([...OPERATIONAL_SETTING_KEYS]);
    expect(operational.isMultistoreEnabled).toBe(true);
    const policy = pickSettings(settings, INVENTORY_POLICY_SETTING_KEYS);
    for (const key of INVENTORY_POLICY_SETTING_KEYS) expect(policy[key]).toBeDefined();
    const routes = repo('SamplePOS.Server/src/modules/system-settings/systemSettingsRoutes.ts');
    expect(routes.indexOf('router.use(authenticate)')).toBeLessThan(routes.indexOf("'/operational'"));
    expect(routes).toContain("requireAnyPermission([...INVENTORY_POLICY_READ_PERMISSIONS])");
    expect(routes).toContain("router.get('/', requirePermission('system.read')");
  });

  it('edge sync requires an administrator permission', () => {
    const routes = repo('SamplePOS.Server/src/modules/platform/syncRoutes.ts').match(/router\.(get|post)\([^\n]*/g) ?? [];
    expect(routes.length).toBe(5);
    for (const route of routes) expect(route).toContain('requireSyncAdmin');
  });

  it('shared access groups only use active catalog keys', () => {
    const keys = [
      ...Object.values(groups).flat(),
      ...STORE_LOCATION_LOOKUP_PERMISSIONS,
      ...Object.values(TRANSFER_PERMISSION_KEYS),
      ...INTERNAL_SUPPLY_ACCESS_PERMISSIONS,
      ...INTERNAL_SUPPLY_ISSUE_PERMISSIONS,
      ...Object.values(REPORT_PAGE_PERMISSIONS).flat(),
      ...Object.values(REPORT_PATH_ALTERNATE_PERMISSIONS).flat(),
      ...Object.values(REPORT_PATH_PERMISSIONS),
      ...Object.values(REPORT_TYPE_PERMISSIONS),
      ...Object.values(DOCUMENT_TYPE_PERMISSIONS).flat(),
      ...Object.values(ENTITY_FLOW_PERMISSIONS).flat(),
    ];
    expect(keys.filter((k) => !isValidPermissionKey(k))).toEqual([]);
    expect(keys.filter((k) => INACTIVE_PERMISSION_KEYS.includes(k))).toEqual([]);
    expect(INACTIVE_PERMISSION_KEYS.filter((k) => !isValidPermissionKey(k))).toEqual([]);
  });

  it('migration 672 carries the full catalog', () => {
    const sql = [
      repo('shared/sql/672_rbac_explicit_permissions.sql'),
      repo('shared/sql/674_rbac_steward_distributor.sql'),
    ].join('\n');
    const rows = new Map(
      [...sql.matchAll(/\('([\w.]+)', '(\w+)', '(\w+)', '((?:[^']|'')*)'\)/g)].map((m) => [
        m[1],
        { key: m[1], module: m[2], action: m[3], description: m[4].replace(/''/g, "'") },
      ]),
    );
    const catalog = getAllPermissions();
    expect(rows.size).toBe(catalog.length);
    for (const p of catalog) expect(rows.get(p.key)).toEqual({ ...p });
  });

  it('every generated report type has a category permission', () => {
    const src = repo('SamplePOS.Server/src/modules/reports/reportsController.ts');
    const start = src.indexOf('async generateReport(');
    const body = src.slice(start, src.indexOf('default:', start));
    const cases = [...body.matchAll(/case '([A-Z0-9_]+)':/g)].map((m) => m[1]);
    expect(cases.length).toBeGreaterThan(40);
    expect(cases.filter((c) => !REPORT_TYPE_PERMISSIONS[c])).toEqual([]);
  });

  it('operator workflows can read the data their screens need', () => {
    const reconciliation = repo('SamplePOS.Server/src/routes/erpAccountingRoutes.ts');
    const reads = [...reconciliation.matchAll(/router\.get\(\s*'(\/(?:reconciliation|workspace)\/[^']+)',\s*requirePermission\('([^']+)'\)/g)];
    expect(reads.length).toBeGreaterThan(20);
    for (const [, path, key] of reads) {
      if (path.includes('/evidence/')) continue;
      expect({ path, keys: [key] }).toEqual({ path, keys: [...groups.RECONCILIATION_PERMISSIONS] });
    }

    const kitchen = repo('SamplePOS.Server/src/modules/kitchen-production/kitchenProductionRoutes.ts');
    const kitchenReads = [...kitchen.matchAll(/router\.get\(\s*'([^']+)',\s*(\w+)/g)].filter(([, p]) => p !== '/enabled');
    for (const [, path, guard] of kitchenReads) {
      expect({ path, guard }).toEqual({ path, guard: path.startsWith('/analytics') ? 'requirePermission' : 'requireKitchenRead' });
    }

    const departments = repo('SamplePOS.Server/src/modules/sales-departments/salesDepartmentRoutes.ts');
    expect(departments.indexOf("'/offline-snapshot'")).toBeGreaterThan(0);
    expect(departments.indexOf("'/offline-snapshot'")).toBeLessThan(departments.indexOf("'/:id'"));
    expect(groups.SALES_DEPARTMENT_ATTRIBUTION_PERMISSIONS).toEqual(expect.arrayContaining([...groups.POS_CATALOG_PERMISSIONS]));
    expect(groups.SALES_DEPARTMENT_LOOKUP_PERMISSIONS).not.toContain('pos.read');

    const expenses = repo('SamplePOS.Server/src/routes/expenseRoutes.ts');
    expect(expenses).toContain("router.get('/summary', requireExpenseReport,");
    const expenseReportKeys = expenses.match(/requireExpenseReport = requireAnyPermission\(\[([^\]]+)\]/)?.[1] ?? '';
    expect([...expenseReportKeys.matchAll(/'([^']+)'/g)].map((m) => m[1])).toEqual(REPORT_PAGE_PERMISSIONS['/reports/expenses']);
    expect(expenses).toContain("router.get('/payment-accounts', requireAnyPermission([...PAYMENT_ACCOUNT_LOOKUP_PERMISSIONS]),");
  });

  it('report routes guard themselves with their own path', () => {
    for (const file of [
      'SamplePOS.Server/src/modules/reports/reportsRoutes.ts',
      'SamplePOS.Server/src/routes/businessReportRoutes.ts',
    ]) {
      const src = repo(file);
      for (const m of src.matchAll(/router\.\w+\(\s*'([^']+)',\s*requireReportPath\('([^']+)'\)/g)) {
        expect(m[2]).toBe(m[1]);
      }
      expect(src).not.toMatch(/'reports\.read'/);
    }
  });
});
