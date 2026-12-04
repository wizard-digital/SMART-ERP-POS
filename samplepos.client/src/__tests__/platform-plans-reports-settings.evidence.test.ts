/**
 * Evidence: plan report + setting entitlements cover the real modules (no hollow packaging).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  PLAN_REPORT_CATALOG,
  PLAN_SETTING_CATALOG,
  TENANT_CAPABILITY_CATALOG,
  assertReportCatalogUnique,
  planSsotFingerprint,
  resolveReportAccessByHubKey,
  resolveReportAccessByPath,
  resolveSettingAccess,
} from '@shared/capabilities';

const root = path.resolve(__dirname, '../../..');
function read(rel: string): string {
  return readFileSync(path.join(root, rel), 'utf8');
}
function gate(name: string, ok: boolean, detail: string) {
  expect({ name, ok, detail }).toEqual({ name, ok: true, detail });
}

describe('platform plans reports+settings coverage evidence', () => {
  it('locks hub report count + setting catalog vs Settings capability catalog', () => {
    const reportsPage = read('samplepos.client/src/pages/ReportsPage.tsx');
    const plansPage = read('samplepos.client/src/pages/platform/PlansPage.tsx');
    const panel = read('samplepos.client/src/components/settings/TenantCapabilitiesSettingsPanel.tsx');
    const hook = read('samplepos.client/src/hooks/useReportAccess.ts');
    const settingHook = read('samplepos.client/src/hooks/useSettingAccess.ts');
    const svc = read('SamplePOS.Server/src/modules/platform/planFeatureService.ts');
    const ctrl = read('SamplePOS.Server/src/modules/system-settings/systemSettingsController.ts');

    const hubKeys = [
      ...reportsPage.matchAll(/value:\s*'([A-Z0-9_]+)'/g),
    ].map((m) => m[1]);
    const uniqueHub = [...new Set(hubKeys)];
    const catalogHubs = new Set(
      PLAN_REPORT_CATALOG.filter((r) => r.hubKey).map((r) => r.hubKey as string),
    );
    const missingHub = uniqueHub.filter((k) => !catalogHubs.has(k));
    const pathReports = PLAN_REPORT_CATALOG.filter((r) => r.path);
    const { dupIds, dupPaths, dupHubKeys } = assertReportCatalogUnique();
    const fp = planSsotFingerprint();
    const settingCaps = TENANT_CAPABILITY_CATALOG.filter(
      (c) => c.settingsPanel === 'optional_modules' || c.settingsPanel === 'warehouse',
    );

    gate('HUB_COUNT', uniqueHub.length >= 40, `${uniqueHub.length} REPORT_OPTIONS`);
    gate('CATALOG_GE_HUB', PLAN_REPORT_CATALOG.length >= uniqueHub.length, `${PLAN_REPORT_CATALOG.length}>=${uniqueHub.length}`);
    gate('HUB_CLOSED', missingHub.length === 0, missingHub.join(',') || 'all hub keys in catalog');
    gate('PATH_DEDICATED', pathReports.length >= 14, `${pathReports.length} path reports`);
    gate('UNIQUE', dupIds.length + dupPaths.length + dupHubKeys.length === 0, 'no catalog dups');
    gate('FP_REPORTS', fp.reportCount === PLAN_REPORT_CATALOG.length, `${fp.reportCount}`);
    gate('FP_SETTINGS', fp.settingCount === PLAN_SETTING_CATALOG.length, `${fp.settingCount}`);
    gate(
      'SETTING_EQ_CAPS',
      PLAN_SETTING_CATALOG.length === settingCaps.length,
      `${PLAN_SETTING_CATALOG.length}===${settingCaps.length}`,
    );
    gate('UI_SETTINGS_TAB', plansPage.includes("setTab('settings')"), 'Plans Settings tab');
    gate('UI_HUB_FILTER', reportsPage.includes('useReportHubAllows') && reportsPage.includes('planAllowsHub'), 'hub filter');
    gate('HOOK_HUB', hook.includes('resolveReportAccessByHubKey'), 'hub resolve hook');
    gate('HOOK_SETTING', settingHook.includes('resolveSettingAccess'), 'setting access hook');
    gate('PANEL_PLAN', panel.includes('useSettingAccessAllows') && panel.includes('planAllowsSetting'), 'settings panel plan filter');
    gate('SVC_SETTING_CAT', svc.includes('settingCatalog') && svc.includes('PLAN_SETTING_CATALOG'), 'matrix settingCatalog');
    gate('API_SETTING_GATE', ctrl.includes('assertPlanAllowsCapabilityEnables'), 'PATCH settings plan gate');

    const ents = ['pos', 'reports', 'report.sales_analysis', 'setting.sales_targets'];
    gate(
      'HUB_ALLOW',
      resolveReportAccessByHubKey(ents, 'SALES_REPORT', 'PROFESSIONAL') === true,
      'hub allow',
    );
    gate(
      'HUB_DENY',
      resolveReportAccessByHubKey(ents, 'TAX_COMPLIANCE', 'PROFESSIONAL') === false,
      'hub deny when explicit matrix',
    );
    gate(
      'SETTING_ALLOW',
      resolveSettingAccess(ents, 'sales_targets', 'PROFESSIONAL') === true,
      'setting allow',
    );
    gate(
      'SETTING_DENY',
      resolveSettingAccess(ents, 'restaurant', 'PROFESSIONAL') === false,
      'setting deny when explicit matrix',
    );

    // Drift fixes
    gate(
      'PATH_FAIL_CLOSED',
      resolveReportAccessByPath(ents, '/reports/not-a-real-report', 'PROFESSIONAL') === false,
      'unknown path denied',
    );
    gate(
      'ORDERS_PATH_OR',
      resolveReportAccessByPath(
        ['pos', 'reports', 'report.cancelled_orders_report'],
        '/reports/orders',
        'PROFESSIONAL',
      ) === true,
      'cancelled-only still opens orders path',
    );
    gate(
      'CLIENT_GENERATE_GATE',
      reportsPage.includes('planAllowsHub(selectedReport)'),
      'generate checks hub entitlement',
    );
    gate(
      'SERVER_GENERATE_GATE',
      read('SamplePOS.Server/src/modules/reports/reportsController.ts').includes(
        'getPlanReportByHubKey',
      ),
      'POST /generate checks report.*',
    );
  });
});
