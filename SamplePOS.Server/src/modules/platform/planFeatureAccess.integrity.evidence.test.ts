/**
 * PRECISION EVIDENCE — tenant may only access modules on their plan (SSOT).
 *
 * Proves (not alleges):
 *  1. Cold cache == PLAN_LIMITS defaults
 *  2. Injected FREE matrix blocks accounting/inventory/crm/pricing via requireFeature
 *  3. Injected PROFESSIONAL without crm/pricing blocks those; keeps accounting
 *  4. plansThatIncludeFeature reflects injected matrix (not stale PLAN_LIMITS)
 *  5. Migration seed + catalog + PLAN_LIMITS default ids are a closed set
 *  6. server.ts requireFeature ids ⊆ catalog; crm/pricing use dedicated features
 */
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import type { Request, Response, NextFunction } from 'express';
import { PLAN_LIMITS, type TenantPlan } from '../../../../shared/types/tenant.js';
import {
  PLAN_FEATURE_CATALOG,
  PLAN_FEATURE_IDS,
  normalizePlanFeatureIds,
} from '../../../../shared/capabilities/planFeatureCatalog.js';
import { defaultReportIdsForTier } from '../../../../shared/capabilities/planReportCatalog.js';
import { defaultSettingIdsForTier } from '../../../../shared/capabilities/planSettingCatalog.js';
import { requireFeature } from '../../middleware/requireFeature.js';
import {
  __setPlanFeatureCacheForTests,
  getPlanFeatures,
  planHasFeature,
  plansThatIncludeFeature,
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

function runMiddleware(
  feature: string,
  plan: TenantPlan,
): { status: number; body: Record<string, unknown> } | { next: true } {
  const mw = requireFeature(feature);
  let status = 0;
  let body: Record<string, unknown> = {};
  let nextCalled = false;
  const req = {
    tenant: { id: 't1', slug: 'proof', plan },
  } as unknown as Request;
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
  return { status, body };
}

describe('plan feature access integrity (SSOT evidence)', () => {
  afterEach(() => {
    __setPlanFeatureCacheForTests(null);
  });

  afterAll(() => {
    const passed = gates.filter((g) => g.ok).length;
    // eslint-disable-next-line no-console
    console.log(`PLAN_FEATURE_ACCESS_EVIDENCE ${passed}/${gates.length} PASS`);
  });

  it('cold defaults match PLAN_LIMITS modules + default report + setting packs', () => {
    __setPlanFeatureCacheForTests(null);
    for (const plan of ['FREE', 'STARTER', 'PROFESSIONAL', 'ENTERPRISE'] as const) {
      const expected = [
        ...PLAN_LIMITS[plan].features,
        ...defaultReportIdsForTier(plan),
        ...defaultSettingIdsForTier(plan),
      ].sort();
      gate(
        `COLD_${plan}`,
        JSON.stringify([...getPlanFeatures(plan)].sort()) === JSON.stringify(expected),
        `${plan} cold cache == PLAN_LIMITS + default reports + default settings`,
      );
    }
    const catalog = new Set(PLAN_FEATURE_IDS);
    for (const f of Object.values(PLAN_LIMITS).flatMap((p) => p.features)) {
      gate(`CATALOG_HAS_${f}`, catalog.has(f), `${f} in PLAN_FEATURE_CATALOG`);
    }
  });

  it('FREE tenant is denied modules not on FREE plan (middleware)', () => {
    __setPlanFeatureCacheForTests({
      FREE: ['pos', 'customers', 'basic_reports'],
      STARTER: [...PLAN_LIMITS.STARTER.features],
      PROFESSIONAL: [...PLAN_LIMITS.PROFESSIONAL.features],
      ENTERPRISE: [...PLAN_LIMITS.ENTERPRISE.features],
    });

    gate('FREE_POS_ALLOW', 'next' in runMiddleware('pos', 'FREE'), 'FREE allows pos');
    gate('FREE_CUSTOMERS_ALLOW', 'next' in runMiddleware('customers', 'FREE'), 'FREE allows customers');
    // basic_reports on FREE aliases to reports parent gate (suite on/off)
    gate('FREE_REPORTS_VIA_BASIC', 'next' in runMiddleware('reports', 'FREE'), 'FREE basic_reports unlocks reports API');

    for (const blocked of [
      'inventory',
      'accounting',
      'purchase_orders',
      'crm',
      'pricing',
      'hr',
      'invoices',
      'expenses',
      'suppliers',
      'sales',
      'quotations',
      'distribution',
      'restaurant',
    ] as const) {
      const r = runMiddleware(blocked, 'FREE');
      gate(
        `FREE_DENY_${blocked}`,
        !('next' in r) && r.status === 403 && r.body.error_code === 'ERR_PLAN_FEATURE_BLOCKED',
        `FREE blocks ${blocked} with ERR_PLAN_FEATURE_BLOCKED`,
      );
    }
  });

  it('custom PROFESSIONAL without crm/pricing blocks those APIs only', () => {
    const pro = PLAN_LIMITS.PROFESSIONAL.features.filter((f) => f !== 'crm' && f !== 'pricing');
    __setPlanFeatureCacheForTests({
      FREE: [...PLAN_LIMITS.FREE.features],
      STARTER: [...PLAN_LIMITS.STARTER.features],
      PROFESSIONAL: pro,
      ENTERPRISE: [...PLAN_LIMITS.ENTERPRISE.features],
    });

    gate('PRO_NO_CRM', !planHasFeature('PROFESSIONAL', 'crm'), 'crm removed from PROFESSIONAL');
    gate('PRO_NO_PRICING', !planHasFeature('PROFESSIONAL', 'pricing'), 'pricing removed');
    gate('PRO_HAS_ACCOUNTING', planHasFeature('PROFESSIONAL', 'accounting'), 'accounting kept');

    const crm = runMiddleware('crm', 'PROFESSIONAL');
    const pricing = runMiddleware('pricing', 'PROFESSIONAL');
    const accounting = runMiddleware('accounting', 'PROFESSIONAL');

    gate(
      'MW_CRM_403',
      !('next' in crm) && crm.status === 403,
      'requireFeature(crm) 403 on customized PROFESSIONAL',
    );
    gate(
      'MW_PRICING_403',
      !('next' in pricing) && pricing.status === 403,
      'requireFeature(pricing) 403 on customized PROFESSIONAL',
    );
    gate('MW_ACCOUNTING_NEXT', 'next' in accounting, 'requireFeature(accounting) allows');

    gate(
      'PLANS_CRM_HINT',
      !plansThatIncludeFeature('crm').includes('PROFESSIONAL') &&
        plansThatIncludeFeature('crm').includes('ENTERPRISE'),
      'plansThatIncludeFeature(crm) excludes PROFESSIONAL after edit',
    );
  });

  it('normalize rejects unknown modules; migration seed closed under catalog', () => {
    gate(
      'NORMALIZE',
      JSON.stringify(normalizePlanFeatureIds(['pos', 'ghost', 'accounting', 'pos'])) ===
        JSON.stringify(['pos', 'accounting']),
      'normalize drops unknown + dedupes',
    );

    const sql = read('shared/sql/656_platform_plan_features.sql');
    const seeded = [...sql.matchAll(/\('(FREE|STARTER|PROFESSIONAL|ENTERPRISE)',\s*'([^']+)'\)/g)].map(
      (m) => m[2],
    );
    const catalog = new Set(PLAN_FEATURE_IDS);
    for (const f of seeded) {
      gate(`SEED_${f}`, catalog.has(f), `migration seed feature ${f} ∈ catalog`);
    }
    gate('SEED_NONEMPTY', seeded.length >= 30, `seeded ${seeded.length} plan×feature rows`);
  });

  it('server + client wire to resolver SSOT (source evidence)', () => {
    const server = read('SamplePOS.Server/src/server.ts');
    const req = read('SamplePOS.Server/src/middleware/requireFeature.ts');
    const cfg = read('SamplePOS.Server/src/modules/tenant/tenantConfigRoutes.ts');
    const hook = read('samplepos.client/src/hooks/useFeatureAccess.ts');
    const plansMirror = read('samplepos.client/src/types/plans.ts');
    const ctx = read('samplepos.client/src/contexts/TenantContext.tsx');
    const app = read('samplepos.client/src/App.tsx');
    const layout = read('samplepos.client/src/components/Layout.tsx');

    gate('MW_USES_GET', req.includes('getPlanFeatures'), 'requireFeature → getPlanFeatures');
    gate(
      'MW_NO_PLAN_LIMITS_LOOKUP',
      !req.includes('PLAN_LIMITS[') && req.includes('getPlanBaseTier'),
      'requireFeature accepts custom plan slugs (no PLAN_LIMITS[plan] reject)',
    );
    gate('CFG_USES_GET', cfg.includes('getPlanFeatures'), 'tenant config → getPlanFeatures');
    gate(
      'CRM_ROUTE',
      /requireFeature\('crm'\).*crmRoutes|crmRoutes[\s\S]{0,40}requireFeature\('crm'\)/.test(
        server.replace(/\s+/g, ' '),
      ) || server.includes("requireFeature('crm'), crmRoutes"),
      'CRM API gated by crm',
    );
    gate(
      'PRICING_ROUTE',
      server.includes("requireFeature('pricing'), pricingEngineRoutes"),
      'Pricing API gated by pricing',
    );
    gate(
      'HOOK_FAIL_CLOSED',
      hook.includes('planFeaturesAllowModule') && hook.includes('return false'),
      'useFeatureAccess fail-closed via shared allow',
    );
    gate(
      'PLANS_REEXPORT',
      plansMirror.includes("from '../../../shared/types/tenant'") &&
        !plansMirror.includes("STARTER: {\n        features:"),
      'client plans.ts re-exports shared PLAN_LIMITS (no fork)',
    );
    gate(
      'CTX_DEFAULT_FREE',
      ctx.includes("plan: 'FREE'") && ctx.includes("'basic_reports'"),
      'TenantContext default fail-closed FREE features',
    );
    gate(
      'EXPENSES_FEATURE',
      app.includes('path="/expenses"') &&
        /path="\/expenses"[\s\S]{0,400}requiredFeature="expenses"/.test(app),
      '/expenses requires expenses plan module',
    );
    gate(
      'SUPPLIERS_UI',
      layout.includes("feature: 'suppliers'") &&
        /path="\/suppliers"[\s\S]{0,250}requiredFeature="suppliers"/.test(app),
      'Suppliers UI+route use dedicated suppliers module',
    );
    gate(
      'RESTAURANT_UI',
      layout.includes("feature: 'restaurant'") &&
        /path="\/restaurant"[\s\S]{0,250}requiredFeature="restaurant"/.test(app),
      'Restaurant UI+route use restaurant module',
    );
    gate(
      'DISTRIBUTION_UI',
      layout.includes("feature: 'distribution'") &&
        /path="\/distribution\/sales-orders"[\s\S]{0,250}requiredFeature="distribution"/.test(app),
      'Distribution UI+route use distribution module',
    );
    gate(
      'SALES_UI',
      layout.includes("path: '/sales'") &&
        layout.includes("feature: 'sales'") &&
        /path="\/sales"[\s\S]{0,250}requiredFeature="sales"/.test(app),
      'Sales UI+route use sales module',
    );
    gate(
      'QUOTATIONS_UI',
      layout.includes("feature: 'quotations'") &&
        /path="\/quotations"[\s\S]{0,250}requiredFeature="quotations"/.test(app),
      'Quotations UI+route use quotations module',
    );

    // Every requireFeature('x') in server.ts must be a catalog id
    const used = [...server.matchAll(/requireFeature\('([^']+)'\)/g)].map((m) => m[1]);
    const catalog = new Set(PLAN_FEATURE_IDS);
    for (const f of new Set(used)) {
      gate(`SERVER_FEAT_${f}`, catalog.has(f), `server requireFeature('${f}') ∈ catalog`);
    }
    gate('SERVER_FEATS_FOUND', used.length >= 20, `found ${used.length} requireFeature calls`);

    // Catalog labels exist for evidence UI
    gate('CATALOG_LEN', PLAN_FEATURE_CATALOG.length === PLAN_FEATURE_IDS.length, 'catalog length stable');
  });
});
