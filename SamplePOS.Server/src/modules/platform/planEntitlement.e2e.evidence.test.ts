/**
 * LIVE E2E evidence — create plan → set modules/reports → resolve allow/deny → assignable.
 * Exercises the same service path Platform Admin uses (not UI browser).
 */
import pg from 'pg';
import { PLAN_REPORT_IDS, resolveReportAccess } from '../../../../shared/capabilities/planReportCatalog.js';
import { REPORT_NONE_SENTINEL } from '../../../../shared/capabilities/planEntitlementSsot.js';
import {
  __setPlanFeatureCacheForTests,
  assertPlanAssignable,
  createPlatformPlan,
  getPlanBaseTier,
  hydratePlanFeatureCache,
  planHasFeature,
  planHasReport,
  replacePlanFeatures,
  resolvePlanLimits,
} from './planFeatureService.js';
import { requireFeature } from '../../middleware/requireFeature.js';
import type { Request, Response, NextFunction } from 'express';

const DATABASE_URL =
  process.env.DATABASE_URL || 'postgresql://postgres:password@localhost:5432/pos_system';

const gates: { id: string; ok: boolean; detail: string }[] = [];
function gate(id: string, ok: boolean, detail: string): void {
  gates.push({ id, ok, detail });
  expect({ id, ok, detail }).toEqual({ id, ok: true, detail });
}

function runMw(feature: string, plan: string): boolean {
  const mw = requireFeature(feature);
  let next = false;
  mw(
    { tenant: { id: 'e2e', slug: 'e2e', plan } } as unknown as Request,
    {
      status() {
        return this;
      },
      json() {
        return this;
      },
    } as unknown as Response,
    (() => {
      next = true;
    }) as NextFunction,
  );
  return next;
}

describe('plan entitlement LIVE E2E evidence', () => {
  let pool: pg.Pool;
  const slug = 'E2E_REVERIFY';

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: DATABASE_URL });
  });

  afterAll(async () => {
    // eslint-disable-next-line no-console
    console.log(
      `PLAN_ENTITLEMENT_E2E_EVIDENCE ${gates.filter((g) => g.ok).length}/${gates.length} PASS`,
    );
    try {
      await pool.query(`DELETE FROM platform_plan_features WHERE plan = $1`, [slug]);
      await pool.query(`DELETE FROM platform_plans WHERE slug = $1`, [slug]);
    } catch {
      /* ignore */
    }
    __setPlanFeatureCacheForTests(null);
    await pool.end();
  });

  it('create → customize reports → middleware + resolve stay consistent', async () => {
    await pool.query(`DELETE FROM platform_plan_features WHERE plan = $1`, [slug]);
    await pool.query(`DELETE FROM platform_plans WHERE slug = $1`, [slug]);
    __setPlanFeatureCacheForTests(null);

    const created = await createPlatformPlan(
      pool,
      {
        slug,
        name: 'E2E Reverify',
        description: 'live e2e',
        baseTier: 'STARTER',
        cloneFrom: 'STARTER',
      },
      'e2e-proof',
    );
    gate('CREATE', created.slug === slug && created.baseTier === 'STARTER', JSON.stringify(created));
    gate('ASSIGNABLE', (await assertPlanAssignable(pool, slug)).slug === slug, 'assertPlanAssignable');
    gate('LIMITS', resolvePlanLimits(slug).maxUsers === 5, 'STARTER limits');

    // Restrict to two reports only
    const saved = await replacePlanFeatures(
      pool,
      slug,
      [
        'pos',
        'customers',
        'inventory',
        'reports',
        'report.sales_analysis',
        'report.inventory_valuation',
      ],
      'e2e-proof',
    );
    gate('SAVE_HAS_SALES', saved.includes('report.sales_analysis'), 'saved sales');
    gate('SAVE_NO_ORDERS', !saved.includes('report.orders'), 'orders not saved');
    gate('SAVE_NO_SENTINEL', !saved.includes(REPORT_NONE_SENTINEL), 'not deny-all');

    gate('MOD_POS', planHasFeature(slug, 'pos'), 'pos');
    gate('MOD_NO_ACCT', !planHasFeature(slug, 'accounting'), 'no accounting');
    gate('RPT_SALES', planHasReport(slug, 'report.sales_analysis'), 'sales allow');
    gate('RPT_TAX', !planHasReport(slug, 'report.tax_compliance'), 'tax deny');
    gate('MW_POS', runMw('pos', slug), 'requireFeature pos');
    gate('MW_ACCT', !runMw('accounting', slug), 'requireFeature accounting blocked');

    let allow = 0;
    for (const rid of PLAN_REPORT_IDS) {
      const ok = planHasReport(slug, rid);
      const shared = resolveReportAccess(saved, rid, getPlanBaseTier(slug));
      gate(`ALIGN_${rid}`, ok === shared, `${ok}`);
      if (ok) allow++;
    }
    gate('ALLOW_2', allow === 2, `allow=${allow}`);

    // Deny-all path
    const denied = await replacePlanFeatures(pool, slug, ['pos', 'reports'], 'e2e-proof');
    gate('DENY_SENTINEL', denied.includes(REPORT_NONE_SENTINEL), 'report._none written');
    gate('DENY_SALES', !planHasReport(slug, 'report.sales_analysis'), 'sales denied after none');

    // Unknown plan not assignable
    let threw = false;
    try {
      await assertPlanAssignable(pool, 'NO_SUCH_PLAN_XYZ');
    } catch {
      threw = true;
    }
    gate('UNKNOWN_REJECT', threw, 'unknown plan rejected');

    // Re-hydrate still consistent
    __setPlanFeatureCacheForTests(null);
    await hydratePlanFeatureCache(pool);
    gate('REHYDRATE_DENY', !planHasReport(slug, 'report.sales_analysis'), 'persist after hydrate');
    gate('REHYDRATE_POS', planHasFeature(slug, 'pos'), 'pos after hydrate');
  });
});
