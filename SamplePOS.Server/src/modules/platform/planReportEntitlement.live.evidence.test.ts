/**
 * LIVE DB evidence — custom plan report matrix on local master (not alleged).
 */
import pg from 'pg';
import {
  PLAN_REPORT_IDS,
  defaultReportIdsForTier,
  resolveReportAccess,
} from '../../../../shared/capabilities/planReportCatalog.js';
import {
  __setPlanFeatureCacheForTests,
  hydratePlanFeatureCache,
  getPlanBaseTier,
  planHasFeature,
  planHasReport,
  resolvePlanLimits,
} from './planFeatureService.js';

const DATABASE_URL =
  process.env.DATABASE_URL || 'postgresql://postgres:password@localhost:5432/pos_system';

type Gate = { id: string; ok: boolean; detail: string };
const gates: Gate[] = [];

function gate(id: string, ok: boolean, detail: string): void {
  gates.push({ id, ok, detail });
  expect({ id, ok, detail }).toEqual({ id, ok: true, detail });
}

describe('plan report entitlement LIVE DB evidence', () => {
  let pool: pg.Pool;
  const slug = 'PROOF_RETAIL';

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: DATABASE_URL });
  });

  afterAll(async () => {
    const passed = gates.filter((g) => g.ok).length;
    // eslint-disable-next-line no-console
    console.log(`PLAN_REPORT_LIVE_DB_EVIDENCE ${passed}/${gates.length} PASS`);
    try {
      await pool.query(`DELETE FROM platform_plan_features WHERE plan = $1`, [slug]);
      await pool.query(`DELETE FROM platform_plans WHERE slug = $1`, [slug]);
    } catch {
      /* ignore cleanup */
    }
    await pool.end();
  });

  afterEach(() => {
    __setPlanFeatureCacheForTests(null);
  });

  it('hydrates custom plan and enforces explicit report allow/deny', async () => {
    const schema = await pool.query<{ v: number }>(
      `SELECT MAX(version)::int AS v FROM schema_version`,
    );
    gate('SCHEMA_GTE_657', (schema.rows[0]?.v ?? 0) >= 657, `schema=${schema.rows[0]?.v}`);

    await pool.query(`DELETE FROM platform_plan_features WHERE plan = $1`, [slug]);
    await pool.query(`DELETE FROM platform_plans WHERE slug = $1`, [slug]);
    await pool.query(
      `INSERT INTO platform_plans (slug, name, description, base_tier, is_system, is_active, sort_order)
       VALUES ($1, 'Proof Retail', 'live evidence', 'STARTER', false, true, 210)`,
      [slug],
    );
    const feats = [
      'pos',
      'customers',
      'inventory',
      'reports',
      'report.sales_analysis',
      'report.inventory_valuation',
    ];
    for (const f of feats) {
      await pool.query(`INSERT INTO platform_plan_features (plan, feature) VALUES ($1, $2)`, [
        slug,
        f,
      ]);
    }

    __setPlanFeatureCacheForTests(null);
    await hydratePlanFeatureCache(pool);

    gate('BASE_TIER', getPlanBaseTier(slug) === 'STARTER', 'baseTier=STARTER');
    gate('LIMITS', resolvePlanLimits(slug).maxUsers === 5, 'STARTER quantity limits');
    gate('MOD_POS', planHasFeature(slug, 'pos'), 'pos on');
    gate('MOD_NO_ACCT', !planHasFeature(slug, 'accounting'), 'accounting off');
    gate('RPT_SALES', planHasReport(slug, 'report.sales_analysis'), 'sales allow');
    gate('RPT_VAL', planHasReport(slug, 'report.inventory_valuation'), 'valuation allow');
    gate('RPT_TAX', !planHasReport(slug, 'report.tax_compliance'), 'tax deny');
    gate(
      'RPT_ORDERS',
      !planHasReport(slug, 'report.orders'),
      'orders deny (STARTER default would allow)',
    );
    gate(
      'DEFAULT_WOULD_ORDERS',
      defaultReportIdsForTier('STARTER').includes('report.orders'),
      'proves deny is explicit matrix',
    );

    let allow = 0;
    for (const rid of PLAN_REPORT_IDS) {
      const ok = planHasReport(slug, rid);
      const shared = resolveReportAccess(
        [
          'pos',
          'customers',
          'inventory',
          'reports',
          'report.sales_analysis',
          'report.inventory_valuation',
        ],
        rid,
        'STARTER',
      );
      gate(`ALIGN_${rid}`, ok === shared, `service≡shared (${ok})`);
      if (ok) allow++;
    }
    gate('ALLOW_EXACT_2', allow === 2, `allowCount=${allow}`);
  });
});
