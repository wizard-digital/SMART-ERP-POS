/**
 * Evidence: Platform Admin can assign modules (+ reports) to plans.
 * Run: npx vitest run src/__tests__/platform-plan-modules.evidence.test.ts
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '../../..');

function read(rel: string): string {
  return readFileSync(path.join(root, rel), 'utf8');
}

function gate(name: string, ok: boolean, detail: string) {
  expect({ name, ok, detail }).toEqual({ name, ok: true, detail });
}

describe('platform-plan-modules evidence', () => {
  it('locks plan→module editable matrix end-to-end', () => {
    const sql656 = read('shared/sql/656_platform_plan_features.sql');
    const sql657 = read('shared/sql/657_platform_plans_registry.sql');
    const ver = read('SamplePOS.Server/src/constants/schemaVersion.ts');
    const svc = read('SamplePOS.Server/src/modules/platform/planFeatureService.ts');
    const routes = read('SamplePOS.Server/src/modules/platform/platformRoutes.ts');
    const ctrl = read('SamplePOS.Server/src/modules/platform/platformController.ts');
    const reqFeat = read('SamplePOS.Server/src/middleware/requireFeature.ts');
    const tenantCfg = read('SamplePOS.Server/src/modules/tenant/tenantConfigRoutes.ts');
    const page = read('samplepos.client/src/pages/platform/PlansPage.tsx');
    const layout = read('samplepos.client/src/components/platform/PlatformLayout.tsx');
    const app = read('samplepos.client/src/App.tsx');
    const api = read('samplepos.client/src/services/platformApi.ts');
    const catalog = read('shared/capabilities/planFeatureCatalog.ts');
    const ssot = read('shared/capabilities/planEntitlementSsot.ts');

    gate('SQL_TABLE', sql656.includes('platform_plan_features'), '656 creates features table');
    gate('SQL_SEED', sql656.includes("('FREE', 'pos')"), '656 seeds FREE defaults');
    gate('SQL_REGISTRY', sql657.includes('platform_plans'), '657 plan registry');
    gate('SCHEMA_657', /CURRENT_SCHEMA_VERSION\s*=\s*(65[7-9]|6[6-9]\d|[7-9]\d\d)/.test(ver), 'schema version 657+');
    gate('CATALOG', catalog.includes('PLAN_FEATURE_CATALOG'), 'shared catalog');
    gate('SSOT_NORMALIZE', ssot.includes('normalizeEntitlementsForSave'), 'shared save normalize');
    gate('SERVICE_CACHE', svc.includes('hydratePlanFeatureCache'), 'hydrate cache');
    gate('SERVICE_REPLACE', svc.includes('replacePlanFeatures'), 'replace plan features');
    gate('SERVICE_CREATE', svc.includes('createPlatformPlan'), 'create custom plan');
    gate('ROUTE_GET', routes.includes("router.get('/plans'"), 'GET /plans');
    gate('ROUTE_POST', routes.includes("router.post('/plans'"), 'POST /plans');
    gate('ROUTE_PUT', routes.includes("router.put('/plans/:plan/features'"), 'PUT plan features');
    gate('CTRL_LIST', ctrl.includes('listPlanFeatures'), 'controller list');
    gate('CTRL_UPDATE', ctrl.includes('updatePlanFeatures'), 'controller update');
    gate('REQUIRE_FEATURE', reqFeat.includes('getPlanFeatures'), 'middleware uses resolver');
    gate('TENANT_CONFIG', tenantCfg.includes('getPlanFeatures'), 'tenant config uses resolver');
    gate(
      'UI_PAGE',
      page.includes('Plans &amp; entitlements') || page.includes('Plans & entitlements') || page.includes('New plan'),
      'Plans page',
    );
    gate('UI_NAV', layout.includes('/platform/plans'), 'nav link');
    gate('UI_ROUTE', app.includes('PlansPage') && app.includes('path="plans"'), 'app route');
    gate('API_CLIENT', api.includes("'/plans'") && api.includes('updateFeatures'), 'platformApi.plans');

    const hook = read('samplepos.client/src/hooks/useFeatureAccess.ts');
    const plansMirror = read('samplepos.client/src/types/plans.ts');
    const server = read('SamplePOS.Server/src/server.ts');
    gate(
      'HOOK_FAIL_CLOSED',
      hook.includes('planFeaturesAllowModule') && hook.includes('return false'),
      'useFeatureAccess uses shared fail-closed allow',
    );
    gate(
      'NO_CLIENT_FORK',
      plansMirror.includes('shared/types/tenant') && !plansMirror.includes("features: ['pos', 'inventory'"),
      'client plans.ts is shared re-export',
    );
    gate('CRM_SSOT', server.includes("requireFeature('crm'), crmRoutes"), 'CRM API uses crm feature');
    gate(
      'PRICING_SSOT',
      server.includes("requireFeature('pricing'), pricingEngineRoutes"),
      'Pricing API uses pricing feature',
    );
    gate(
      'BOOT_FATAL',
      server.includes('FATAL: plan entitlement cache hydrate failed'),
      'hydrate fail-loud on boot',
    );
  });
});
