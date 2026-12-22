/**
 * LIVE DB evidence — resolveLinesForSale stamps PRODUCT / UNASSIGNED on a real tenant.
 * Uses acme-store (has products) unless TENANT_DATABASE_URL is set.
 * Creates a throwaway department and restores the product default afterward.
 */
import pg from 'pg';
import { salesDepartmentService } from './salesDepartmentService.js';
import {
  acquireSalesDepartmentLiveLock,
  SALES_DEPARTMENT_LIVE_LOCK_TIMEOUT_MS,
} from './salesDepartmentsLiveLock.js';
import {
  stationMappingColumnDefault,
  useDefaultSalesDepartmentPolicy,
} from './salesDepartmentsLivePolicy.js';

const TENANT_URL =
  process.env.TENANT_DATABASE_URL ||
  'postgresql://postgres:password@localhost:5432/pos_tenant_acme_store';

type Gate = { id: string; ok: boolean; detail: string };
const gates: Gate[] = [];

function gate(id: string, ok: boolean, detail: string): void {
  gates.push({ id, ok, detail });
  expect({ id, ok, detail }).toEqual({ id, ok: true, detail });
}

describe('Sales Departments LIVE attribution evidence', () => {
  let pool: pg.Pool;
  let productId: string | null = null;
  let priorDefault: string | null = null;
  let deptId: string | null = null;
  const proofCode = `PROOF_${Date.now().toString(36).toUpperCase()}`;

  let releaseLiveLock: (() => Promise<void>) | null = null;
  let restorePolicy: (() => Promise<void>) | null = null;

  beforeAll(async () => {
    releaseLiveLock = await acquireSalesDepartmentLiveLock(TENANT_URL);
    pool = new pg.Pool({ connectionString: TENANT_URL });
    restorePolicy = await useDefaultSalesDepartmentPolicy(pool);
  }, SALES_DEPARTMENT_LIVE_LOCK_TIMEOUT_MS);

  afterAll(async () => {
    const passed = gates.filter((g) => g.ok).length;
    // eslint-disable-next-line no-console
    console.log(`SALES_DEPT_LIVE_ATTRIBUTION ${passed}/${gates.length} PASS`);
    try {
      if (productId) {
        await pool.query(
          `UPDATE products SET default_sales_department_id = $2 WHERE id = $1`,
          [productId, priorDefault],
        );
      }
      if (deptId) {
        await pool.query(`DELETE FROM sales_departments WHERE id = $1`, [deptId]);
      }
    } catch (err) {
      console.warn('cleanup:', err instanceof Error ? err.message : err);
    }
    try {
      await restorePolicy?.();
    } catch (err) {
      console.warn('policy restore:', err instanceof Error ? err.message : err);
    }
    await pool.end();
    await releaseLiveLock?.();
  });

  it('PRODUCT stamp from product default; UNASSIGNED when cleared; station map stays off', async () => {
    const schema = await pool.query<{ v: number }>(
      `SELECT MAX(version)::int AS v FROM schema_version`,
    );
    gate('SCHEMA_GTE_668', (schema.rows[0]?.v ?? 0) >= 668, `schema=${schema.rows[0]?.v}`);

    const stationDefault = await stationMappingColumnDefault(pool);
    gate('STATION_MAP_DEFAULT_OFF', stationDefault === 'false', `column_default=${stationDefault}`);

    const product = await pool.query<{
      id: string;
      default_sales_department_id: string | null;
    }>(
      `SELECT id, default_sales_department_id
       FROM products
       WHERE COALESCE(is_active, TRUE) = TRUE
       ORDER BY created_at NULLS LAST
       LIMIT 1`,
    );
    productId = product.rows[0]?.id ?? null;
    priorDefault = product.rows[0]?.default_sales_department_id ?? null;
    gate('HAS_PRODUCT', !!productId, `productId=${productId}`);

    const created = await pool.query<{ id: string; code: string; name: string }>(
      `INSERT INTO sales_departments (code, name, description, is_active)
       VALUES ($1, $2, 'live attribution proof — delete after', TRUE)
       RETURNING id, code, name`,
      [proofCode, `Proof Dept ${proofCode}`],
    );
    deptId = created.rows[0]?.id ?? null;
    gate('DEPT_CREATED', !!deptId, `deptId=${deptId} code=${proofCode}`);

    await pool.query(`UPDATE products SET default_sales_department_id = $2 WHERE id = $1`, [
      productId,
      deptId,
    ]);

    const attributed = await salesDepartmentService.resolveLinesForSale(
      pool,
      [{ productId }],
      {},
    );
    const a0 = attributed[0];
    gate(
      'PRODUCT_SOURCE',
      a0?.attributionSource === 'PRODUCT',
      `source=${a0?.attributionSource}`,
    );
    gate(
      'PRODUCT_STAMP_ID',
      a0?.salesDepartmentId === deptId,
      `id=${a0?.salesDepartmentId}`,
    );
    gate(
      'PRODUCT_STAMP_CODE',
      a0?.salesDepartmentCode === proofCode,
      `code=${a0?.salesDepartmentCode}`,
    );
    gate(
      'PRODUCT_STAMP_NAME',
      !!a0?.salesDepartmentName && a0.salesDepartmentName.includes('Proof'),
      `name=${a0?.salesDepartmentName}`,
    );
    gate('NOT_UNRESOLVED', a0?.unresolved === false, `unresolved=${a0?.unresolved}`);

    await pool.query(`UPDATE products SET default_sales_department_id = NULL WHERE id = $1`, [
      productId,
    ]);
    const cleared = await salesDepartmentService.resolveLinesForSale(
      pool,
      [{ productId }],
      {},
    );
    gate(
      'UNASSIGNED_WHEN_CLEARED',
      cleared[0]?.attributionSource === 'UNASSIGNED',
      `source=${cleared[0]?.attributionSource}`,
    );
    gate(
      'UNASSIGNED_NULL_ID',
      cleared[0]?.salesDepartmentId == null,
      `id=${cleared[0]?.salesDepartmentId}`,
    );
  });
});
