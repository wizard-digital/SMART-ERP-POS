/**
 * Reverify: mismatch scan for plans/reports SSOT (source + runtime cold).
 */
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { PLAN_REPORT_CATALOG } from '../../../../shared/capabilities/planReportCatalog.js';
import { PLAN_FEATURE_IDS } from '../../../../shared/capabilities/planFeatureCatalog.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../../../..');
const gates: { id: string; ok: boolean; detail: string }[] = [];

function gate(id: string, ok: boolean, detail: string): void {
  gates.push({ id, ok, detail });
  expect({ id, ok, detail }).toEqual({ id, ok: true, detail });
}
function read(rel: string): string {
  return readFileSync(path.join(root, rel), 'utf8');
}

describe('plan SSOT reverify (mismatch scan)', () => {
  afterAll(() => {
    // eslint-disable-next-line no-console
    console.log(
      `PLAN_SSOT_REVERIFY ${gates.filter((g) => g.ok).length}/${gates.length} PASS`,
    );
  });

  it('no remaining PLAN_LIMITS[plan] reject in requireFeature; hydrate on boot', () => {
    const mw = read('SamplePOS.Server/src/middleware/requireFeature.ts');
    const server = read('SamplePOS.Server/src/server.ts');
    const cfg = read('SamplePOS.Server/src/modules/tenant/tenantConfigRoutes.ts');
    const billing = read('SamplePOS.Server/src/modules/platform/billingService.ts');
    const tenantSvc = read('SamplePOS.Server/src/modules/platform/tenantService.ts');

    gate('MW_NO_LIMITS_KEY', !mw.includes('PLAN_LIMITS['), 'middleware no PLAN_LIMITS lookup');
    gate('MW_GET_FEATURES', mw.includes('getPlanFeatures'), 'middleware getPlanFeatures');
    gate('BOOT_HYDRATE', server.includes('hydratePlanFeatureCache'), 'boot hydrates plan cache');
    gate('CFG_BASE_TIER', cfg.includes('planBaseTier') && cfg.includes('getPlanBaseTier'), 'config emits planBaseTier');
    gate('BILLING_RESOLVE', billing.includes('resolvePlanLimits'), 'changePlan uses resolvePlanLimits');
    gate(
      'BILLING_NO_LIMITS_KEY',
      !billing.includes('PLAN_LIMITS[tenant.plan') && !billing.includes('PLAN_LIMITS[tenant.plan as'),
      'checkLimits uses resolvePlanLimits not PLAN_LIMITS[slug]',
    );
    gate('TENANT_RESOLVE', tenantSvc.includes('resolvePlanLimits'), 'tenant create/update uses resolvePlanLimits');
    gate('TENANT_ASSERT', tenantSvc.includes('assertPlanAssignable'), 'create/update assert plan registry');
  });

  it('every report catalog path gated; no orphan App gates for unknown paths', () => {
    const app = read('samplepos.client/src/App.tsx');
    const gated = [...app.matchAll(/ReportFeatureGate path="([^"]+)"/g)].map((m) => m[1]);
    const pathReports = PLAN_REPORT_CATALOG.filter((r) => r.path);
    const catalogPaths = new Set(pathReports.map((r) => r.path as string));

    for (const r of pathReports) {
      gate(`CATALOG_GATED_${r.id}`, gated.includes(r.path as string), r.path as string);
    }
    for (const p of gated) {
      gate(`GATE_IN_CATALOG_${p}`, catalogPaths.has(p), `${p} ∈ catalog`);
    }
    gate('GATE_COUNT', gated.length === pathReports.length, `${gated.length}===${pathReports.length}`);
  });

  it('client access path is config SSOT not PLAN_LIMITS for allow/deny', () => {
    const hook = read('samplepos.client/src/hooks/useFeatureAccess.ts');
    const reportHook = read('samplepos.client/src/hooks/useReportAccess.ts');
    const featureGate = read('samplepos.client/src/components/auth/FeatureGate.tsx');
    const reportGate = read('samplepos.client/src/components/auth/ReportFeatureGate.tsx');
    const ctx = read('samplepos.client/src/contexts/TenantContext.tsx');

    gate('HOOK_FAIL_CLOSED', hook.includes('return false'), 'useFeatureAccess fail-closed');
    gate('HOOK_USES_CONFIG', hook.includes('planFeatures'), 'hook uses planFeatures');
    gate('REPORT_HOOK_SHARED', reportHook.includes('resolveReportAccess'), 'report hook shared resolve');
    gate(
      'FEATURE_GATE_DISPLAY_ONLY_LIMITS',
      featureGate.includes('useFeatureAccess') &&
        featureGate.includes('minimumDefaultTierForFeature') &&
        featureGate.includes('typically available') &&
        !featureGate.includes('PLAN_LIMITS['),
      'FeatureGate deny uses hook; shared minimumDefaultTierForFeature for hint',
    );
    gate('REPORT_GATE_HOOK', reportGate.includes('useReportPathAccess'), 'ReportFeatureGate uses report hook');
    gate('CTX_DEFAULT_FREE', ctx.includes("'basic_reports'") && ctx.includes("plan: 'FREE'"), 'default FREE fail-closed');
  });

  it('module catalog has no report.* ids (partition invariant)', () => {
    for (const id of PLAN_FEATURE_IDS) {
      gate(`MOD_${id}`, !String(id).startsWith('report.'), `${id} not report.*`);
    }
  });
});
