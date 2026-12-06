/**
 * PRECISION EVIDENCE — custom plans + per-report entitlements are consistent.
 * Fail-closed: every gate asserts ok===true; verdict is pass-count only.
 */
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { PLAN_LIMITS, type TenantPlan } from '../../../../shared/types/tenant.js';
import { PLAN_FEATURE_IDS } from '../../../../shared/capabilities/planFeatureCatalog.js';
import {
  PLAN_REPORT_CATALOG,
  PLAN_REPORT_IDS,
  defaultReportIdsForTier,
  resolveReportAccess,
  resolveReportAccessByPath,
  getPlanReportByPath,
} from '../../../../shared/capabilities/planReportCatalog.js';
import { requireFeature } from '../../middleware/requireFeature.js';
import type { Request, Response, NextFunction } from 'express';
import {
  __setPlanFeatureCacheForTests,
  getPlanFeatures,
  getPlanBaseTier,
  planHasFeature,
  planHasReport,
  resolvePlanLimits,
} from './planFeatureService.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../..');

type Gate = { id: string; ok: boolean; detail: string };
const gates: Gate[] = [];

function gate(id: string, ok: boolean, detail: string): void {
  gates.push({ id, ok, detail });
  expect({ id, ok, detail }).toEqual({ id, ok: true, detail });
}

function read(rel: string): string {
  return readFileSync(path.join(repoRoot, rel), 'utf8');
}

function runMw(feature: string, plan: string): { next: true } | { status: number; code?: string } {
  const mw = requireFeature(feature);
  let status = 0;
  let body: Record<string, unknown> = {};
  let nextCalled = false;
  const req = { tenant: { id: 't1', slug: 'proof', plan } } as unknown as Request;
  const res = {
    status(code: number) {
      status = code;
      return this;
    },
    json(payload: Record<string, unknown>) {
      body = payload;
      return this;
    },
  } as unknown as Response;
  const next: NextFunction = () => {
    nextCalled = true;
  };
  mw(req, res, next);
  if (nextCalled) return { next: true };
  return { status, code: String(body.error_code || '') };
}

describe('plan report entitlement integrity (SSOT evidence)', () => {
  afterEach(() => {
    __setPlanFeatureCacheForTests(null);
  });

  afterAll(() => {
    const passed = gates.filter((g) => g.ok).length;
    // eslint-disable-next-line no-console
    console.log(`PLAN_REPORT_ENTITLEMENT_EVIDENCE ${passed}/${gates.length} PASS`);
  });

  it('catalog paths are closed under App ReportFeatureGate', () => {
    const app = read('samplepos.client/src/App.tsx');
    const pathReports = PLAN_REPORT_CATALOG.filter((r) => r.path);
    gate('CATALOG_NONEMPTY', PLAN_REPORT_CATALOG.length >= 14, `${PLAN_REPORT_CATALOG.length} reports`);
    gate('HUB_OR_PATH', PLAN_REPORT_CATALOG.every((r) => r.path || r.hubKey), 'every report has path or hubKey');
    for (const r of pathReports) {
      const wrapped =
        app.includes(`ReportFeatureGate path="${r.path}"`) ||
        app.includes(`ReportFeatureGate path={'${r.path}'}`);
      gate(`APP_GATE_${r.id}`, wrapped, `${r.path} wrapped`);
    }
  });

  it('explicit matrix: allow listed reports, deny all others (custom plan)', () => {
    const custom = 'JRS_RETAIL';
    const ents = [
      'pos',
      'customers',
      'inventory',
      'reports',
      'report.sales_analysis',
      'report.inventory_valuation',
    ];
    __setPlanFeatureCacheForTests(
      {
        FREE: [...PLAN_LIMITS.FREE.features],
        STARTER: [...PLAN_LIMITS.STARTER.features],
        PROFESSIONAL: [...PLAN_LIMITS.PROFESSIONAL.features],
        ENTERPRISE: [...PLAN_LIMITS.ENTERPRISE.features],
        [custom]: ents,
      },
      [
        {
          slug: custom,
          name: 'JRS Retail',
          description: 'proof',
          baseTier: 'STARTER',
          isSystem: false,
          isActive: true,
          sortOrder: 200,
        },
      ],
    );

    gate('CUSTOM_BASE_TIER', getPlanBaseTier(custom) === 'STARTER', 'baseTier STARTER');
    gate(
      'CUSTOM_LIMITS',
      resolvePlanLimits(custom).maxUsers === PLAN_LIMITS.STARTER.maxUsers,
      'limits from STARTER',
    );
    gate('CUSTOM_HAS_POS', planHasFeature(custom, 'pos'), 'pos module');
    gate('CUSTOM_NO_ACCOUNTING', !planHasFeature(custom, 'accounting'), 'accounting off');
    gate(
      'CUSTOM_ALLOW_SALES',
      planHasReport(custom, 'report.sales_analysis') === true,
      'sales_analysis allow',
    );
    gate(
      'CUSTOM_ALLOW_VAL',
      planHasReport(custom, 'report.inventory_valuation') === true,
      'valuation allow',
    );
    gate(
      'CUSTOM_DENY_TAX',
      planHasReport(custom, 'report.tax_compliance') === false,
      'tax_compliance deny',
    );
    gate(
      'CUSTOM_DENY_ORDERS',
      planHasReport(custom, 'report.orders') === false,
      'orders deny despite STARTER defaults',
    );

    // planHasReport ≡ resolveReportAccess(getPlanFeatures)
    for (const rid of PLAN_REPORT_IDS) {
      const viaSvc = planHasReport(custom, rid);
      const viaShared = resolveReportAccess(getPlanFeatures(custom), rid, getPlanBaseTier(custom));
      gate(`ALIGN_${rid}`, viaSvc === viaShared, `planHasReport===resolve (${viaSvc})`);
    }

    // Path resolve matches id resolve (path-bearing reports only)
    for (const r of PLAN_REPORT_CATALOG.filter((x) => x.path)) {
      const byId = resolveReportAccess(ents, r.id, 'STARTER');
      const byPath = resolveReportAccessByPath(ents, r.path as string, 'STARTER');
      gate(`PATH_${r.id}`, byId === byPath, `${r.path} path≡id`);
    }

    // Module middleware still gates APIs by module only (not report.*)
    gate('MW_POS', 'next' in runMw('pos', custom), 'requireFeature(pos) allow');
    gate(
      'MW_ACCT',
      !('next' in runMw('accounting', custom)) && runMw('accounting', custom).status === 403,
      'requireFeature(accounting) 403',
    );
  });

  it('no explicit reports → default pack for base tier when reports module on', () => {
    __setPlanFeatureCacheForTests({
      PROFESSIONAL: [...PLAN_LIMITS.PROFESSIONAL.features], // modules only, no report.*
    });
    const defaults = new Set(defaultReportIdsForTier('PROFESSIONAL'));
    for (const rid of PLAN_REPORT_IDS) {
      const expectOn = defaults.has(rid);
      gate(
        `DEFAULT_${rid}`,
        planHasReport('PROFESSIONAL', rid) === expectOn,
        expectOn ? 'default on' : 'default off',
      );
    }
  });

  it('reports module off → all report entitlements false even with defaults', () => {
    __setPlanFeatureCacheForTests({
      STARTER: ['pos', 'customers', 'inventory'], // no reports / basic_reports / report.*
    });
    for (const rid of PLAN_REPORT_IDS) {
      gate(
        `NO_MOD_${rid}`,
        planHasReport('STARTER', rid) === false,
        'denied without reports module',
      );
    }
  });

  it('wire: service/API/UI/config/gate closed loop', () => {
    const svc = read('SamplePOS.Server/src/modules/platform/planFeatureService.ts');
    const ctrl = read('SamplePOS.Server/src/modules/platform/platformController.ts');
    const routes = read('SamplePOS.Server/src/modules/platform/platformRoutes.ts');
    const cfg = read('SamplePOS.Server/src/modules/tenant/tenantConfigRoutes.ts');
    const page = read('samplepos.client/src/pages/platform/PlansPage.tsx');
    const tenants = read('samplepos.client/src/pages/platform/TenantsPage.tsx');
    const gateUi = read('samplepos.client/src/components/auth/ReportFeatureGate.tsx');
    const hook = read('samplepos.client/src/hooks/useReportAccess.ts');
    const hub = read('samplepos.client/src/pages/ReportsPage.tsx');
    const sql = read('shared/sql/657_platform_plans_registry.sql');
    const ver = read('SamplePOS.Server/src/constants/schemaVersion.ts');

    gate('SQL_REGISTRY', sql.includes('platform_plans'), '657 platform_plans');
    gate('SCHEMA_657', /CURRENT_SCHEMA_VERSION\s*=\s*(65[7-9]|6[6-9]\d|[7-9]\d\d)/.test(ver), 'schema 657+');
    gate('SVC_CREATE', svc.includes('createPlatformPlan'), 'createPlatformPlan');
    gate('SVC_REPLACE', svc.includes('normalizeEntitlementsForSave'), 'save uses shared entitlement SSOT');
    gate('CTRL_CREATE', ctrl.includes('createPlatformPlan'), 'controller create');
    gate('ROUTE_POST', routes.includes("router.post('/plans'"), 'POST /plans');
    gate('CFG_BASE', cfg.includes('planBaseTier') && cfg.includes('getPlanBaseTier'), 'tenant config base tier');
    gate('CFG_FEATS', cfg.includes('getPlanFeatures'), 'tenant config features');
    gate('UI_CREATE', page.includes('Create plan') && page.includes('New plan'), 'Plans create UI');
    gate('UI_TABS', page.includes("setTab('reports')") || page.includes("'reports'"), 'Reports tab');
    gate('TENANT_CUSTOM', tenants.includes('planMeta') && tenants.includes('custom'), 'Change Plan uses registry');
    gate('GATE_HOOK', gateUi.includes('useReportPathAccess') && hook.includes('resolveReportAccess'), 'gate→hook→shared');
    gate(
      'HUB_FILTER',
      hub.includes('useReportPathAllows') &&
        hub.includes('planAllowsPath') &&
        hub.includes('useReportHubAllows') &&
        hub.includes('planAllowsHub'),
      'hub filters via shared path + hubKey hooks',
    );

    // Every dedicated path in catalog resolves via getPlanReportByPath
    for (const r of PLAN_REPORT_CATALOG.filter((x) => x.path)) {
      gate(`BY_PATH_${r.id}`, getPlanReportByPath(r.path)?.id === r.id, `path map ${r.path}`);
    }

    // Module catalog does not contain report.* (partition invariant)
    for (const id of PLAN_FEATURE_IDS) {
      gate(`MOD_NOT_REPORT_${id}`, !id.startsWith('report.'), `${id} is module`);
    }
  });

  it('system cold packs stable for all tiers', () => {
    __setPlanFeatureCacheForTests(null);
    for (const tier of ['FREE', 'STARTER', 'PROFESSIONAL', 'ENTERPRISE'] as TenantPlan[]) {
      const feats = getPlanFeatures(tier);
      for (const m of PLAN_LIMITS[tier].features) {
        gate(`COLD_MOD_${tier}_${m}`, feats.includes(m), `${tier} has module ${m}`);
      }
      for (const rid of defaultReportIdsForTier(tier)) {
        gate(`COLD_RPT_${tier}_${rid}`, feats.includes(rid), `${tier} has default ${rid}`);
      }
    }
  });
});
