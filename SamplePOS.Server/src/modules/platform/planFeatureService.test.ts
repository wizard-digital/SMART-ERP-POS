/**
 * Plan feature resolver — defaults + normalize + catalog coverage.
 */
import { PLAN_LIMITS } from '../../../../shared/types/tenant.js';
import {
  PLAN_FEATURE_CATALOG,
  normalizePlanFeatureIds,
} from '../../../../shared/capabilities/planFeatureCatalog.js';
import { defaultReportIdsForTier } from '../../../../shared/capabilities/planReportCatalog.js';
import {
  getPlanFeatures,
  getAllPlanFeatures,
  planHasFeature,
  planHasReport,
  __setPlanFeatureCacheForTests,
} from './planFeatureService.js';

describe('planFeatureService (cold cache = PLAN_LIMITS + default reports)', () => {
  afterEach(() => {
    __setPlanFeatureCacheForTests(null);
  });

  it('getPlanFeatures includes PLAN_LIMITS modules for each system tier', () => {
    for (const plan of ['FREE', 'STARTER', 'PROFESSIONAL', 'ENTERPRISE'] as const) {
      const feats = getPlanFeatures(plan);
      for (const m of PLAN_LIMITS[plan].features) {
        expect(feats).toContain(m);
      }
    }
  });

  it('unknown plan falls back to FREE defaults', () => {
    const feats = getPlanFeatures('NOT_A_PLAN');
    for (const m of PLAN_LIMITS.FREE.features) {
      expect(feats).toContain(m);
    }
  });

  it('planHasFeature reflects defaults', () => {
    expect(planHasFeature('FREE', 'pos')).toBe(true);
    expect(planHasFeature('FREE', 'accounting')).toBe(false);
    expect(planHasFeature('ENTERPRISE', 'api_access')).toBe(true);
  });

  it('planHasReport uses default packs when no explicit report.* injected', () => {
    expect(planHasReport('FREE', 'report.sales_analysis')).toBe(true);
    expect(planHasReport('STARTER', 'report.sales_analysis')).toBe(true);
    expect(planHasReport('PROFESSIONAL', 'report.tax_compliance')).toBe(true);
  });

  it('explicit report matrix denies unlisted reports', () => {
    __setPlanFeatureCacheForTests({
      PROFESSIONAL: ['pos', 'reports', 'report.sales_analysis'],
    });
    expect(planHasReport('PROFESSIONAL', 'report.sales_analysis')).toBe(true);
    expect(planHasReport('PROFESSIONAL', 'report.tax_compliance')).toBe(false);
  });

  it('report._none sentinel denies all catalog reports', () => {
    __setPlanFeatureCacheForTests({
      STARTER: ['pos', 'reports', 'report._none'],
    });
    expect(planHasReport('STARTER', 'report.sales_analysis')).toBe(false);
    expect(planHasReport('STARTER', 'report.orders')).toBe(false);
  });

  it('getAllPlanFeatures returns system tiers when cold', () => {
    const all = getAllPlanFeatures();
    expect(Object.keys(all).sort()).toEqual(['ENTERPRISE', 'FREE', 'PROFESSIONAL', 'STARTER']);
  });
});

describe('planFeatureCatalog', () => {
  it('covers every default PLAN_LIMITS feature id', () => {
    const catalogIds = new Set(PLAN_FEATURE_CATALOG.map((f) => f.id));
    for (const feats of Object.values(PLAN_LIMITS).map((p) => p.features)) {
      for (const f of feats) {
        expect(catalogIds.has(f)).toBe(true);
      }
    }
  });

  it('normalizePlanFeatureIds drops unknowns and duplicates', () => {
    expect(normalizePlanFeatureIds(['pos', 'pos', 'nope', 'accounting', ''])).toEqual([
      'pos',
      'accounting',
    ]);
  });

  it('defaultReportIdsForTier is non-empty for STARTER+', () => {
    expect(defaultReportIdsForTier('FREE').length).toBeGreaterThan(0);
    expect(defaultReportIdsForTier('STARTER').length).toBeGreaterThan(
      defaultReportIdsForTier('FREE').length,
    );
    expect(defaultReportIdsForTier('ENTERPRISE').length).toBeGreaterThanOrEqual(
      defaultReportIdsForTier('PROFESSIONAL').length,
    );
  });
});
