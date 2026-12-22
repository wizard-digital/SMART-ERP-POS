/**
 * LIVE archive guard — a Sales Department that is still configured as an attribution
 * default (fallback, register, product, category) must not be archivable; once the
 * defaults are cleared, archive succeeds and keeps the row for history.
 *
 * Local acme-store only. Not production. Restores every default it touches.
 */
import pg from 'pg';
import { salesDepartmentService } from './salesDepartmentService.js';
import {
  acquireSalesDepartmentLiveLock,
  SALES_DEPARTMENT_LIVE_LOCK_TIMEOUT_MS,
} from './salesDepartmentsLiveLock.js';

const TENANT_URL =
  process.env.TENANT_DATABASE_URL ||
  'postgresql://postgres:password@localhost:5432/pos_tenant_acme_store';

type Gate = { id: string; ok: boolean; detail: string };
const gates: Gate[] = [];

function gate(id: string, ok: boolean, detail: string): void {
  gates.push({ id, ok, detail });
  expect({ id, ok, detail }).toEqual({ id, ok: true, detail });
}

async function archiveError(pool: pg.Pool, id: string): Promise<string | null> {
  try {
    await salesDepartmentService.archive(pool, id);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

describe('Sales Departments ARCHIVE GUARD live evidence', () => {
  let pool: pg.Pool;
  const stamp = Date.now().toString(36).toUpperCase();
  let deptId: string | null = null;
  let productId: string | null = null;
  let productOriginal: string | null = null;
  let categoryId: string | null = null;
  let categoryOriginal: string | null = null;
  let registerId: string | null = null;
  let registerOriginal: string | null = null;
  let stationId: string | null = null;
  let stationOriginal: string | null = null;
  let fallbackOriginal: string | null = null;
  let fallbackCaptured = false;

  let releaseLiveLock: (() => Promise<void>) | null = null;

  beforeAll(async () => {
    releaseLiveLock = await acquireSalesDepartmentLiveLock(TENANT_URL);
    pool = new pg.Pool({ connectionString: TENANT_URL });
  }, SALES_DEPARTMENT_LIVE_LOCK_TIMEOUT_MS);

  afterAll(async () => {
    const passed = gates.filter((g) => g.ok).length;
    // eslint-disable-next-line no-console
    console.log(`SALES_DEPT_ARCHIVE_GUARD ${passed}/${gates.length} PASS`);
    try {
      if (productId) {
        await pool.query(`UPDATE products SET default_sales_department_id = $2 WHERE id = $1`, [
          productId,
          productOriginal,
        ]);
      }
      if (categoryId) {
        await pool.query(
          `UPDATE product_categories SET default_sales_department_id = $2 WHERE id = $1`,
          [categoryId, categoryOriginal]
        );
      }
      if (registerId) {
        await pool.query(
          `UPDATE cash_registers SET default_sales_department_id = $2 WHERE id = $1`,
          [registerId, registerOriginal]
        );
      }
      if (stationId) {
        await pool.query(
          `UPDATE restaurant_stations SET default_sales_department_id = $2 WHERE id = $1`,
          [stationId, stationOriginal]
        );
      }
      if (fallbackCaptured) {
        await pool.query(`UPDATE system_settings SET sales_department_fallback_id = $1`, [
          fallbackOriginal,
        ]);
      }
      if (deptId) {
        await pool.query(`DELETE FROM sales_departments WHERE id = $1`, [deptId]);
      }
    } catch (e) {
      console.warn('archive-guard cleanup:', e instanceof Error ? e.message : e);
    }
    await pool.end();
    await releaseLiveLock?.();
  });

  it('blocks archive while the department is any default; allows it once cleared', async () => {
    const schema = await pool.query<{ v: number }>(`SELECT MAX(version)::int AS v FROM schema_version`);
    gate('SCHEMA_GTE_669', (schema.rows[0]?.v ?? 0) >= 669, `schema=${schema.rows[0]?.v}`);

    const dept = await pool.query<{ id: string }>(
      `INSERT INTO sales_departments (code, name, is_active) VALUES ($1, $2, TRUE) RETURNING id`,
      [`AG_${stamp}`, `Archive Guard ${stamp}`]
    );
    deptId = dept.rows[0].id;

    const prod = await pool.query<{ id: string; d: string | null }>(
      `SELECT id, default_sales_department_id AS d FROM products ORDER BY created_at LIMIT 1`
    );
    productId = prod.rows[0]?.id ?? null;
    productOriginal = prod.rows[0]?.d ?? null;
    gate('HAS_PRODUCT', !!productId, `productId=${productId}`);

    // Product default blocks
    await pool.query(`UPDATE products SET default_sales_department_id = $2 WHERE id = $1`, [
      productId,
      deptId,
    ]);
    const prodErr = await archiveError(pool, deptId);
    gate(
      'PRODUCT_DEFAULT_BLOCKS',
      !!prodErr && prodErr.includes('1 product') && prodErr.includes(`AG_${stamp}`),
      `err=${prodErr}`
    );
    await pool.query(`UPDATE products SET default_sales_department_id = $2 WHERE id = $1`, [
      productId,
      productOriginal,
    ]);

    // Category default blocks
    const cat = await pool.query<{ id: string; d: string | null }>(
      `SELECT id, default_sales_department_id AS d FROM product_categories LIMIT 1`
    );
    if (cat.rows[0]) {
      categoryId = cat.rows[0].id;
      categoryOriginal = cat.rows[0].d;
      await pool.query(
        `UPDATE product_categories SET default_sales_department_id = $2 WHERE id = $1`,
        [categoryId, deptId]
      );
      const catErr = await archiveError(pool, deptId);
      gate('CATEGORY_DEFAULT_BLOCKS', !!catErr && catErr.includes('1 category'), `err=${catErr}`);
      await pool.query(
        `UPDATE product_categories SET default_sales_department_id = $2 WHERE id = $1`,
        [categoryId, categoryOriginal]
      );
    }

    // Register default blocks (table optional per tenant)
    const regTable = await pool.query<{ t: string | null }>(
      `SELECT to_regclass('public.cash_registers')::text AS t`
    );
    if (regTable.rows[0]?.t) {
      const reg = await pool.query<{ id: string; d: string | null }>(
        `SELECT id, default_sales_department_id AS d FROM cash_registers LIMIT 1`
      );
      if (reg.rows[0]) {
        registerId = reg.rows[0].id;
        registerOriginal = reg.rows[0].d;
        await pool.query(
          `UPDATE cash_registers SET default_sales_department_id = $2 WHERE id = $1`,
          [registerId, deptId]
        );
        const regErr = await archiveError(pool, deptId);
        gate('REGISTER_DEFAULT_BLOCKS', !!regErr && regErr.includes('1 register'), `err=${regErr}`);
        await pool.query(
          `UPDATE cash_registers SET default_sales_department_id = $2 WHERE id = $1`,
          [registerId, registerOriginal]
        );
      }
    }

    // Kitchen station default blocks (table optional per tenant)
    const stTable = await pool.query<{ t: string | null }>(
      `SELECT to_regclass('public.restaurant_stations')::text AS t`
    );
    if (stTable.rows[0]?.t) {
      const st = await pool.query<{ id: string; d: string | null }>(
        `SELECT id, default_sales_department_id AS d FROM restaurant_stations LIMIT 1`
      );
      if (st.rows[0]) {
        stationId = st.rows[0].id;
        stationOriginal = st.rows[0].d;
        await pool.query(
          `UPDATE restaurant_stations SET default_sales_department_id = $2 WHERE id = $1`,
          [stationId, deptId]
        );
        const stErr = await archiveError(pool, deptId);
        gate(
          'STATION_DEFAULT_BLOCKS',
          !!stErr && stErr.includes('1 kitchen station'),
          `err=${stErr}`
        );
        await pool.query(
          `UPDATE restaurant_stations SET default_sales_department_id = $2 WHERE id = $1`,
          [stationId, stationOriginal]
        );
      }
    }

    // Fallback blocks
    const fb = await pool.query<{ f: string | null }>(
      `SELECT sales_department_fallback_id AS f FROM system_settings LIMIT 1`
    );
    fallbackOriginal = fb.rows[0]?.f ?? null;
    fallbackCaptured = true;
    await pool.query(`UPDATE system_settings SET sales_department_fallback_id = $1`, [deptId]);
    const fbErr = await archiveError(pool, deptId);
    gate('FALLBACK_BLOCKS', !!fbErr && fbErr.includes('the fallback department'), `err=${fbErr}`);

    // Fallback + product together: message names both
    await pool.query(`UPDATE products SET default_sales_department_id = $2 WHERE id = $1`, [
      productId,
      deptId,
    ]);
    const bothErr = await archiveError(pool, deptId);
    gate(
      'COMBINED_MESSAGE',
      !!bothErr &&
        bothErr.includes('the fallback department') &&
        bothErr.includes(' and the default for 1 product'),
      `err=${bothErr}`
    );
    await pool.query(`UPDATE products SET default_sales_department_id = $2 WHERE id = $1`, [
      productId,
      productOriginal,
    ]);

    await pool.query(`UPDATE system_settings SET sales_department_fallback_id = $1`, [
      fallbackOriginal,
    ]);

    // Still active after every blocked attempt
    const mid = await pool.query<{ is_active: boolean; archived_at: string | null }>(
      `SELECT is_active, archived_at FROM sales_departments WHERE id = $1`,
      [deptId]
    );
    gate(
      'STILL_ACTIVE_AFTER_BLOCKS',
      mid.rows[0]?.is_active === true && mid.rows[0]?.archived_at === null,
      JSON.stringify(mid.rows[0])
    );

    // No references → archive succeeds, row retained
    const okErr = await archiveError(pool, deptId);
    const after = await pool.query<{ is_active: boolean; archived_at: string | null }>(
      `SELECT is_active, archived_at FROM sales_departments WHERE id = $1`,
      [deptId]
    );
    gate(
      'ARCHIVE_WHEN_UNREFERENCED',
      okErr === null && after.rows[0]?.is_active === false && after.rows[0]?.archived_at !== null,
      `err=${okErr} row=${JSON.stringify(after.rows[0])}`
    );

    // Second archive is idempotent-safe (not found, no state change)
    const again = await archiveError(pool, deptId);
    gate('REARCHIVE_REJECTED', !!again, `err=${again}`);
  });
});
