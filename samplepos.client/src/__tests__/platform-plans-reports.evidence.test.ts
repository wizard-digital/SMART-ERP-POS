/**
 * Evidence: create plans + per-report entitlements (Platform Admin).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  PLAN_REPORT_CATALOG,
  resolveReportAccess,
} from '@shared/capabilities';

const root = path.resolve(__dirname, '../../..');
function read(rel: string): string {
  return readFileSync(path.join(root, rel), 'utf8');
}
function gate(name: string, ok: boolean, detail: string) {
  expect({ name, ok, detail }).toEqual({ name, ok: true, detail });
}

describe('platform-plans-reports evidence', () => {
  it('locks custom plans + report entitlements SSOT', () => {
    const sql = read('shared/sql/657_platform_plans_registry.sql');
    const ver = read('SamplePOS.Server/src/constants/schemaVersion.ts');
    const svc = read('SamplePOS.Server/src/modules/platform/planFeatureService.ts');
    const routes = read('SamplePOS.Server/src/modules/platform/platformRoutes.ts');
    const page = read('samplepos.client/src/pages/platform/PlansPage.tsx');
    const catalog = read('shared/capabilities/planReportCatalog.ts');
    const gateUi = read('samplepos.client/src/components/auth/ReportFeatureGate.tsx');
    const app = read('samplepos.client/src/App.tsx');

    gate('SQL_PLANS', sql.includes('CREATE TABLE IF NOT EXISTS platform_plans'), 'platform_plans table');
    gate('SCHEMA_657', /CURRENT_SCHEMA_VERSION\s*=\s*(65[7-9]|6[6-9]\d|[7-9]\d\d)/.test(ver), 'schema 657+');
    gate('CREATE_PLAN', svc.includes('createPlatformPlan'), 'createPlatformPlan service');
    gate('ROUTE_POST', routes.includes("router.post('/plans'"), 'POST /plans');
    gate('UI_CREATE', page.includes('New plan') && page.includes('Create plan'), 'create plan UI');
    gate('UI_REPORTS_TAB', page.includes("setTab('reports')") || page.includes("'reports'"), 'Reports tab');
    gate('UI_SETTINGS_TAB', page.includes("setTab('settings')") || page.includes("'settings'"), 'Settings tab');
    gate('REPORT_CATALOG', catalog.includes('PLAN_REPORT_CATALOG'), 'report catalog');
    gate('REPORT_GATE', gateUi.includes('ReportFeatureGate'), 'ReportFeatureGate');
    gate(
      'APP_REPORT_GATE',
      app.includes('ReportFeatureGate') && app.includes('/reports/inventory/valuation'),
      'App wraps catalogued reports',
    );
    gate('CATALOG_SIZE', PLAN_REPORT_CATALOG.length >= 47, `${PLAN_REPORT_CATALOG.length} reports`);

    // Precision: explicit matrix denies others
    const ents = ['pos', 'reports', 'report.sales_analysis'];
    gate(
      'RESOLVE_ALLOW',
      resolveReportAccess(ents, 'report.sales_analysis', 'PROFESSIONAL') === true,
      'explicit report allowed',
    );
    gate(
      'RESOLVE_DENY',
      resolveReportAccess(ents, 'report.tax_compliance', 'PROFESSIONAL') === false,
      'unlisted report denied when matrix explicit',
    );
  });
});
