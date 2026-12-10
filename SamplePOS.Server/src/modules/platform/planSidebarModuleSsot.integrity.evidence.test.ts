/**
 * PRECISION EVIDENCE — plan module catalog covers every sidebar product surface.
 * Tenants only receive modules assigned on the plan (fail-closed).
 */
import { readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { PLAN_FEATURE_IDS, PLAN_FEATURE_CATALOG } from '../../../../shared/capabilities/planFeatureCatalog.js';
import { PLAN_LIMITS } from '../../../../shared/types/tenant.js';
import { assertPlanLimitsClosedUnderCatalog } from '../../../../shared/capabilities/planEntitlementSsot.js';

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

/** First-class sidebar modules (excludes admin-only Import/Settings/Roles). */
const SIDEBAR_MODULE_EXPECTATIONS: Array<{ path: string; feature: string }> = [
  { path: '/pos', feature: 'pos' },
  { path: '/restaurant', feature: 'restaurant' },
  { path: '/restaurant/kitchen', feature: 'restaurant' },
  { path: '/kitchen', feature: 'restaurant' },
  { path: '/orders-queue', feature: 'pos' },
  { path: '/inventory', feature: 'inventory' },
  { path: '/customers', feature: 'customers' },
  { path: '/suppliers', feature: 'suppliers' },
  { path: '/sales', feature: 'sales' },
  { path: '/sales/targets', feature: 'sales' },
  { path: '/quotations', feature: 'quotations' },
  { path: '/crm', feature: 'crm' },
  { path: '/hr', feature: 'hr' },
  { path: '/distribution/sales-orders', feature: 'distribution' },
  { path: '/delivery', feature: 'distribution' },
  { path: '/pricing', feature: 'pricing' },
  { path: '/accounting', feature: 'accounting' },
  { path: '/reports', feature: 'reports' },
];

describe('plan sidebar module SSOT integrity', () => {
  afterAll(() => {
    const passed = gates.filter((g) => g.ok).length;
    const payload = {
      ok: passed === gates.length,
      passed,
      total: gates.length,
      catalogCount: PLAN_FEATURE_CATALOG.length,
      catalogIds: [...PLAN_FEATURE_IDS],
      gates,
      generatedAt: new Date().toISOString(),
    };
    writeFileSync(
      path.join(repoRoot, 'PROOF_PLATFORM_PLANS_SIDEBAR_MODULE_SSOT.json'),
      JSON.stringify(payload, null, 2),
    );
    writeFileSync(
      path.join(repoRoot, 'PROOF_PLATFORM_PLANS_SIDEBAR_MODULE_SSOT.md'),
      [
        '# Plan sidebar module SSOT',
        '',
        `Result: **${payload.ok ? 'PASS' : 'FAIL'}** (${passed}/${gates.length})`,
        '',
        `Catalog modules: ${PLAN_FEATURE_CATALOG.length}`,
        '',
        '| Gate | OK | Detail |',
        '|---|---|---|',
        ...gates.map((g) => `| ${g.id} | ${g.ok ? 'PASS' : 'FAIL'} | ${g.detail.replace(/\|/g, '/')} |`),
        '',
      ].join('\n'),
    );
    // eslint-disable-next-line no-console
    console.log(`PLAN_SIDEBAR_MODULE_SSOT ${passed}/${gates.length} PASS`);
  });

  it('catalog closed under PLAN_LIMITS and covers new product modules', () => {
    const drift = assertPlanLimitsClosedUnderCatalog();
    gate('LIMITS_CLOSED', drift.length === 0, drift.length ? drift.join(',') : 'PLAN_LIMITS ⊆ catalog');

    for (const id of [
      'suppliers',
      'sales',
      'quotations',
      'distribution',
      'restaurant',
    ]) {
      gate(`CATALOG_${id}`, PLAN_FEATURE_IDS.includes(id), `${id} in catalog`);
    }

    gate(
      'CATALOG_GE_21',
      PLAN_FEATURE_CATALOG.length >= 21,
      `${PLAN_FEATURE_CATALOG.length} catalog modules`,
    );
  });

  it('Layout + App + server wire each sidebar surface to its module', () => {
    const layout = read('samplepos.client/src/components/Layout.tsx');
    const app = read('samplepos.client/src/App.tsx');
    const server = read('SamplePOS.Server/src/server.ts');

    for (const { path: navPath, feature } of SIDEBAR_MODULE_EXPECTATIONS) {
      const layoutOk =
        layout.includes(`path: '${navPath}'`) &&
        new RegExp(
          `path:\\s*'${navPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'[\\s\\S]{0,220}feature:\\s*'${feature}'`,
        ).test(layout);
      gate(`LAYOUT_${navPath}`, layoutOk, `Layout ${navPath} → feature ${feature}`);

      const escaped = navPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      // Exact path attribute (avoid /kitchen matching /kitchen/production)
      const appOk = new RegExp(
        `path="${escaped}"[\\s\\S]{0,480}requiredFeature="${feature}"`,
      ).test(app);
      gate(`APP_${navPath}`, appOk, `App ${navPath} → requiredFeature ${feature}`);
    }

    const quotationRoutesSrc = read('SamplePOS.Server/src/modules/quotations/quotationRoutes.ts');
    const apiGates: Array<[string, string]> = [
      ["/api/suppliers', requireFeature('suppliers')", 'suppliers'],
      ["/api/sales', requireFeature('pos')", 'sales-api-via-pos'],
      ["/api/sales-targets', requireFeatureExceptEnabled('sales')", 'sales-targets'],
      ["/api/delivery', requireFeature('distribution')", 'delivery'],
      ["/api/distribution', requireFeature('distribution')", 'distribution'],
      ["/api/restaurant', requireFeatureExceptEnabled('restaurant')", 'restaurant'],
      ["/api/kitchen-production', requireFeatureExceptEnabled('restaurant')", 'kitchen-production'],
    ];
    for (const [snippet, label] of apiGates) {
      gate(`API_${label}`, server.includes(snippet), `server ${label} gated`);
    }
    gate(
      'API_quotations_scoped',
      !server.includes("/api', requireFeature('quotations')") &&
        quotationRoutesSrc.includes("requireFeature('quotations')") &&
        quotationRoutesSrc.includes("router.use('/quotations'") &&
        quotationRoutesSrc.includes("router.use('/pos/quote'"),
      'quotations gated on /quotations and /pos/quote without hijacking bare /api',
    );

    gate(
      'NO_SUPPLIERS_AS_CUSTOMERS',
      !server.includes("requireFeature('customers'), supplierRoutes") &&
        !layout.includes("path: '/suppliers'") === false &&
        !/path:\s*'\/suppliers'[\s\S]{0,120}feature:\s*'customers'/.test(layout),
      'suppliers not aliased to customers',
    );
  });

  it('migration 658 seeds new modules; schema version bumped', () => {
    const mig = read('shared/sql/658_plan_modules_sidebar_ssot.sql');
    const schema = read('SamplePOS.Server/src/constants/schemaVersion.ts');
    for (const f of ['suppliers', 'sales', 'quotations', 'distribution', 'restaurant']) {
      gate(`MIG_${f}`, mig.includes(`'${f}'`), `658 mentions ${f}`);
    }
    gate('SCHEMA_658', /CURRENT_SCHEMA_VERSION = (65[89]|6[6-9]\d)/.test(schema), 'schemaVersion >= 658');
    gate(
      'STARTER_HAS_SUPPLIERS',
      PLAN_LIMITS.STARTER.features.includes('suppliers'),
      'STARTER default includes suppliers',
    );
    gate(
      'PRO_HAS_RESTAURANT_DIST',
      PLAN_LIMITS.PROFESSIONAL.features.includes('restaurant') &&
        PLAN_LIMITS.PROFESSIONAL.features.includes('distribution'),
      'PROFESSIONAL default includes restaurant + distribution',
    );
  });
});
