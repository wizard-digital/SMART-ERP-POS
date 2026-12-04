/**
 * SSOT no-drift lock — fails if catalogs, defaults, gates, or save/normalize diverge.
 */
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { PLAN_LIMITS } from '../../../../shared/types/tenant.js';
import { PLAN_REPORT_CATALOG } from '../../../../shared/capabilities/planReportCatalog.js';
import {
  REPORT_NONE_SENTINEL,
  assertPlanLimitsClosedUnderCatalog,
  assertReportCatalogUnique,
  entitlementsForEditor,
  findUnknownEntitlements,
  normalizeEntitlementsForSave,
  planSsotFingerprint,
  resolveReportAccess,
} from '../../../../shared/capabilities/index.js';
import {
  __setPlanFeatureCacheForTests,
  getPlanFeatures,
} from './planFeatureService.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../../../..');
const gates: { id: string; ok: boolean; detail: string }[] = [];

function gate(id: string, ok: boolean, detail: string): void {
  gates.push({ id, ok, detail });
  expect({ id, ok, detail }).toEqual({ id, ok: true, detail });
}

describe('plan SSOT no-drift lock', () => {
  afterEach(() => __setPlanFeatureCacheForTests(null));
  afterAll(() => {
    // eslint-disable-next-line no-console
    console.log(`PLAN_SSOT_NO_DRIFT ${gates.filter((g) => g.ok).length}/${gates.length} PASS`);
  });

  it('shared catalogs closed and unique', () => {
    const missing = assertPlanLimitsClosedUnderCatalog();
    gate('LIMITS_CLOSED', missing.length === 0, missing.join(',') || 'ok');
    const { dupIds, dupPaths } = assertReportCatalogUnique();
    gate('REPORT_IDS_UNIQUE', dupIds.length === 0, dupIds.join(',') || 'ok');
    gate('REPORT_PATHS_UNIQUE', dupPaths.length === 0, dupPaths.join(',') || 'ok');
    const fp = planSsotFingerprint();
    gate('FP_OK', fp.limitsClosed && fp.reportUnique && fp.reportCount >= 14, JSON.stringify(fp));
  });

  it('save normalize + editor expand + resolve stay consistent', () => {
    const withReports = normalizeEntitlementsForSave([
      'pos',
      'reports',
      'report.sales_analysis',
      'ghost',
    ]);
    gate(
      'SAVE_DROPS_GHOST',
      !withReports.includes('ghost') && withReports.includes('report.sales_analysis'),
      withReports.join(','),
    );

    const none = normalizeEntitlementsForSave(['pos', 'reports']);
    gate('SAVE_NONE', none.includes(REPORT_NONE_SENTINEL), none.join(','));
    gate(
      'RESOLVE_NONE',
      resolveReportAccess(none, 'report.sales_analysis', 'STARTER') === false,
      'deny-all',
    );

    const edited = entitlementsForEditor(
      [...PLAN_LIMITS.STARTER.features],
      'STARTER',
    );
    gate(
      'EDITOR_EXPAND',
      edited.some((e) => e.startsWith('report.')),
      'defaults visible in editor',
    );
    gate('UNKNOWN_EMPTY', findUnknownEntitlements(['pos', 'report.sales_analysis']).length === 0, 'ok');
    gate(
      'UNKNOWN_FOUND',
      findUnknownEntitlements(['pos', 'report.not_real', 'nope']).length === 2,
      'detects drift ids',
    );
  });

  it('hydrated cache: unknown plan is empty fail-closed (not FREE leak)', () => {
    __setPlanFeatureCacheForTests({
      FREE: [...PLAN_LIMITS.FREE.features],
      STARTER: [...PLAN_LIMITS.STARTER.features],
    });
    gate('UNKNOWN_EMPTY_FEATS', getPlanFeatures('NOT_REGISTERED').length === 0, 'fail-closed');
    gate('FREE_STILL', getPlanFeatures('FREE').includes('pos'), 'FREE intact');
  });

  it('App gates ≡ catalog paths; server boot fails loud on hydrate', () => {
    const app = readFileSync(path.join(root, 'samplepos.client/src/App.tsx'), 'utf8');
    const server = readFileSync(path.join(root, 'SamplePOS.Server/src/server.ts'), 'utf8');
    const svc = readFileSync(
      path.join(root, 'SamplePOS.Server/src/modules/platform/planFeatureService.ts'),
      'utf8',
    );
    const page = readFileSync(
      path.join(root, 'samplepos.client/src/pages/platform/PlansPage.tsx'),
      'utf8',
    );
    const layout = readFileSync(path.join(root, 'samplepos.client/src/components/Layout.tsx'), 'utf8');
    const reports = readFileSync(path.join(root, 'samplepos.client/src/pages/ReportsPage.tsx'), 'utf8');
    const featHook = readFileSync(
      path.join(root, 'samplepos.client/src/hooks/useFeatureAccess.ts'),
      'utf8',
    );
    const mw = readFileSync(path.join(root, 'SamplePOS.Server/src/middleware/requireFeature.ts'), 'utf8');
    const featGate = readFileSync(
      path.join(root, 'samplepos.client/src/components/auth/FeatureGate.tsx'),
      'utf8',
    );

    const gated = [...app.matchAll(/ReportFeatureGate path="([^"]+)"/g)].map((m) => m[1]);
    const pathReports = PLAN_REPORT_CATALOG.filter((r) => r.path);
    for (const r of pathReports) {
      gate(`GATE_${r.id}`, gated.includes(r.path as string), r.path as string);
    }
    gate('GATE_EQ', gated.length === pathReports.length, `${gated.length}`);
    gate(
      'BOOT_FATAL',
      server.includes('FATAL: plan entitlement cache hydrate failed'),
      'hydrate fail-loud',
    );
    gate('SVC_ASSERT_CATALOG', svc.includes('assertSharedCatalogSsot'), 'hydrate asserts catalogs');
    gate('SVC_NORMALIZE_SAVE', svc.includes('normalizeEntitlementsForSave'), 'save uses shared normalize');
    gate('UI_SHARED_EDITOR', page.includes('entitlementsForEditor'), 'Plans UI shared expand');
    gate('NO_LOCAL_EXPAND', !page.includes('function entitlementsForEditor'), 'no forked expand');
    gate(
      'LAYOUT_SHARED_ALLOW',
      layout.includes('planFeaturesAllowModule') && !layout.includes('planFeatures.length > 0 &&'),
      'nav uses shared fail-closed allow (no duplicate fail-open)',
    );
    gate(
      'HUB_SHARED_HOOK',
      reports.includes('useReportPathAllows') &&
        reports.includes('useReportHubAllows') &&
        !reports.includes('resolveReportAccessByPath') &&
        !reports.includes('resolveReportAccessByHubKey'),
      'Reports hub uses shared hooks only',
    );
    gate(
      'HUB_SHORTCUTS_GATED',
      reports.includes("planAllowsPath('/reports/business-performance')") &&
        reports.includes("planAllowsPath('/reports/tax-compliance')") &&
        reports.includes('planAllowsHub') &&
        !reports.includes('REPORT_OPTION_PLAN_PATH'),
      'hub shortcuts by path + option cards by hubKey',
    );
    gate(
      'LAYOUT_REPORT_PATH',
      layout.includes('reportPath') && layout.includes('planAllowsReportPath'),
      'nav report deep-links check report entitlements',
    );
    gate(
      'BASIC_REPORTS_PARENT_ALIAS',
      readFileSync(
        path.join(root, 'shared/capabilities/planEntitlementSsot.ts'),
        'utf8',
      ).includes("feature === 'reports' && features.includes('basic_reports')"),
      'basic_reports unlocks reports parent checks (item report.* still apply)',
    );
    gate(
      'HOOK_SHARED_ALLOW',
      featHook.includes('planFeaturesAllowModule'),
      'useFeatureAccess → shared allow',
    );
    gate(
      'MW_SHARED_ALLOW',
      mw.includes('planFeaturesAllowModule'),
      'requireFeature → shared allow',
    );
    gate(
      'GATE_HINT_SHARED',
      featGate.includes('minimumDefaultTierForFeature') && !featGate.includes('PLAN_LIMITS['),
      'FeatureGate hint from shared SSOT',
    );
  });
});
