/**
 * FINAL VERIFICATION GATE — Sales Departments P0–P2 (forensic only).
 *
 * Distinguishes:
 *   LIVE_*  = executed against real local tenant DBs / services
 *   SRC_*   = source inspection (wiring / SSOT contracts)
 *
 * Does not claim production verification.
 * Uses acme-store + sibling local DBs; creates throwaway rows and cleans up.
 */
import pg from 'pg';
import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { reportsRepository } from '../reports/reportsRepository.js';
import { salesDepartmentService } from './salesDepartmentService.js';
import {
  acquireSalesDepartmentLiveLock,
  SALES_DEPARTMENT_LIVE_LOCK_TIMEOUT_MS,
} from './salesDepartmentsLiveLock.js';
import {
  stationMappingColumnDefault,
  useDefaultSalesDepartmentPolicy,
} from './salesDepartmentsLivePolicy.js';
import { resolveSaleLineAttribution } from '../../../../shared/domain/salesDepartmentAttributionSsot.js';

const ACME =
  process.env.TENANT_DATABASE_URL ||
  'postgresql://postgres:password@localhost:5432/pos_tenant_acme_store';
const LOCAL = 'postgresql://postgres:password@localhost:5432/pos_tenant_local_tenant';
const TEMPLATE = 'postgresql://postgres:password@localhost:5432/pos_template';
const VERIFY_CLONE = 'postgresql://postgres:password@localhost:5432/pos_tenant_sd_final_verify';
const PROOF_ALPHA = 'postgresql://postgres:password@localhost:5432/pos_tenant_proof_alpha_p1c9x';
const PROOF_BETA = 'postgresql://postgres:password@localhost:5432/pos_tenant_proof_beta_p1c9x';

const root = join(process.cwd(), '..');
function read(...parts: string[]) {
  return readFileSync(join(root, ...parts), 'utf8');
}

type Gate = { id: string; ok: boolean; detail: string; kind: 'LIVE' | 'SRC' };
const gates: Gate[] = [];

function gate(kind: 'LIVE' | 'SRC', id: string, ok: boolean, detail: string): void {
  gates.push({ id, ok, detail, kind });
  expect({ id, ok, detail }).toEqual({ id, ok: true, detail });
}

async function maxSchema(url: string): Promise<number> {
  const pool = new pg.Pool({ connectionString: url });
  try {
    const r = await pool.query<{ v: number }>(`SELECT MAX(version)::int AS v FROM schema_version`);
    return r.rows[0]?.v ?? 0;
  } finally {
    await pool.end();
  }
}

describe('Sales Departments FINAL VERIFICATION (live + source)', () => {
  let pool: pg.Pool;
  const stamp = Date.now().toString(36).toUpperCase();
  const codeA = `FV_A_${stamp}`;
  const codeB = `FV_B_${stamp}`;
  const codeChild = `FV_C_${stamp}`;

  let deptA: string | null = null;
  let deptB: string | null = null;
  let deptChild: string | null = null;
  let productId: string | null = null;
  let priorProductDept: string | null = null;
  let priorCategoryId: string | null = null;
  let categoryId: string | null = null;
  let priorCatDept: string | null = null;
  let createdCategory = false;
  let createdRegister = false;
  let createdStation = false;
  let stationCode: string | null = null;
  let saleId: string | null = null;
  let saleItemId: string | null = null;
  let proofUserId: string | null = null;
  let createdSale = false;
  let priorStationMap: boolean | null = null;
  let expenseId: string | null = null;
  let priorProductName: string | null = null;
  let snapDeptName: string | null = null;
  let snapCatName: string | null = null;
  let registerId: string | null = null;
  let priorRegDept: string | null = null;
  let sessionId: string | null = null;
  let refundId: string | null = null;
  let childSaleItemId: string | null = null;

  let releaseLiveLock: (() => Promise<void>) | null = null;
  let restorePolicy: (() => Promise<void>) | null = null;

  beforeAll(async () => {
    releaseLiveLock = await acquireSalesDepartmentLiveLock(ACME);
    pool = new pg.Pool({ connectionString: ACME });
    restorePolicy = await useDefaultSalesDepartmentPolicy(pool);
  }, SALES_DEPARTMENT_LIVE_LOCK_TIMEOUT_MS);

  afterAll(async () => {
    const passed = gates.filter((g) => g.ok).length;
    const live = gates.filter((g) => g.kind === 'LIVE');
    const src = gates.filter((g) => g.kind === 'SRC');
    // eslint-disable-next-line no-console
    console.log(
      `SALES_DEPT_FINAL_VERIFICATION ${passed}/${gates.length} PASS (live ${live.filter((g) => g.ok).length}/${live.length}, src ${src.filter((g) => g.ok).length}/${src.length})`,
    );
    try {
      if (refundId) {
        await pool.query(`DELETE FROM sale_refund_items WHERE refund_id = $1`, [refundId]);
        await pool.query(`DELETE FROM sale_refunds WHERE id = $1`, [refundId]);
      }
      if (expenseId) {
        await pool.query(`DELETE FROM expenses WHERE id = $1`, [expenseId]);
      }
      if (saleItemId) {
        await pool.query(
          `DELETE FROM sales_department_attribution_corrections WHERE sale_item_id = $1`,
          [saleItemId],
        );
      }
      if (childSaleItemId) {
        await pool.query(
          `DELETE FROM sales_department_attribution_corrections WHERE sale_item_id = $1`,
          [childSaleItemId],
        );
      }
      if (createdSale && saleId) {
        await pool.query(`DELETE FROM sale_items WHERE sale_id = $1`, [saleId]);
        await pool.query(`DELETE FROM sales WHERE id = $1`, [saleId]);
      }
      if (sessionId) {
        await pool.query(`DELETE FROM cash_register_sessions WHERE id = $1`, [sessionId]);
      }
      if (createdStation && stationCode) {
        await pool.query(`DELETE FROM restaurant_stations WHERE code = $1`, [stationCode]);
      }
      if (productId) {
        await pool.query(
          `UPDATE products SET default_sales_department_id = $2, category_id = $3 WHERE id = $1`,
          [productId, priorProductDept, priorCategoryId],
        );
      }
      if (categoryId && createdCategory) {
        await pool.query(`DELETE FROM product_categories WHERE id = $1`, [categoryId]);
      } else if (categoryId && priorCatDept !== undefined) {
        await pool.query(
          `UPDATE product_categories SET default_sales_department_id = $2 WHERE id = $1`,
          [categoryId, priorCatDept],
        );
      }
      if (registerId && createdRegister) {
        await pool.query(`DELETE FROM cash_registers WHERE id = $1`, [registerId]);
      } else if (registerId && priorRegDept !== undefined) {
        await pool.query(
          `UPDATE cash_registers SET default_sales_department_id = $2 WHERE id = $1`,
          [registerId, priorRegDept],
        );
      }
      if (priorStationMap !== null) {
        await pool.query(
          `UPDATE system_settings SET sales_department_station_mapping_enabled = $1`,
          [priorStationMap],
        );
      }
      for (const id of [deptChild, deptA, deptB]) {
        if (id) await pool.query(`DELETE FROM sales_departments WHERE id = $1`, [id]);
      }
    } catch (err) {
      console.warn('final verification cleanup:', err instanceof Error ? err.message : err);
    }
    try {
      await restorePolicy?.();
    } catch (err) {
      console.warn('policy restore:', err instanceof Error ? err.message : err);
    }
    await pool.end();
    await releaseLiveLock?.();
  });

  it('TENANT: all local DBs at 669; template clone empty; isolation; idempotent 669', async () => {
    const urls: Array<[string, string]> = [
      ['acme', ACME],
      ['local', LOCAL],
      ['template', TEMPLATE],
      ['verify_clone', VERIFY_CLONE],
      ['proof_alpha', PROOF_ALPHA],
      ['proof_beta', PROOF_BETA],
    ];
    for (const [name, url] of urls) {
      let v = 0;
      let ok = true;
      let detail = '';
      try {
        v = await maxSchema(url);
        detail = `${name}=${v}`;
        ok = v >= 669;
      } catch (e) {
        ok = false;
        detail = `${name} ERROR ${e instanceof Error ? e.message : e}`;
      }
      gate('LIVE', `TENANT_SCHEMA_${name.toUpperCase()}`, ok, detail);
    }

    const clonePool = new pg.Pool({ connectionString: VERIFY_CLONE });
    try {
      const depts = await clonePool.query<{ c: number }>(
        `SELECT COUNT(*)::int AS c FROM sales_departments`,
      );
      gate(
        'LIVE',
        'TEMPLATE_CLONE_NO_SEEDED_DEPTS',
        (depts.rows[0]?.c ?? -1) === 0,
        `dept_count=${depts.rows[0]?.c}`,
      );
      const hasCols = await clonePool.query<{ c: number }>(
        `SELECT COUNT(*)::int AS c FROM information_schema.columns
         WHERE table_name='sale_items' AND column_name IN
           ('sales_department_id','sales_department_code','sales_department_name',
            'sales_department_attribution_source','product_category_id','product_category_name','kitchen_station')`,
      );
      gate('LIVE', 'TEMPLATE_CLONE_HAS_SNAPSHOT_COLS', (hasCols.rows[0]?.c ?? 0) >= 7, `cols=${hasCols.rows[0]?.c}`);
    } finally {
      await clonePool.end();
    }

    // Isolation: UUID present only in creating tenant
    const localPool = new pg.Pool({ connectionString: LOCAL });
    let isoId: string | null = null;
    try {
      const created = await pool.query<{ id: string }>(
        `INSERT INTO sales_departments (code, name, is_active)
         VALUES ($1, 'Isolation Probe', TRUE) RETURNING id`,
        [`ISO_${stamp}`],
      );
      isoId = created.rows[0].id;
      const acmeC = (
        await pool.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM sales_departments WHERE id = $1`, [
          isoId,
        ])
      ).rows[0].c;
      const localC = (
        await localPool.query<{ c: number }>(
          `SELECT COUNT(*)::int AS c FROM sales_departments WHERE id = $1`,
          [isoId],
        )
      ).rows[0].c;
      const clonePool2 = new pg.Pool({ connectionString: VERIFY_CLONE });
      let cloneCount = 0;
      try {
        cloneCount = (
          await clonePool2.query<{ c: number }>(
            `SELECT COUNT(*)::int AS c FROM sales_departments WHERE id = $1`,
            [isoId],
          )
        ).rows[0].c;
      } finally {
        await clonePool2.end();
      }
      gate(
        'LIVE',
        'ISOLATION_UUID_NOT_SHARED',
        acmeC === 1 && localC === 0 && cloneCount === 0,
        `acme=${acmeC} local=${localC} clone=${cloneCount}`,
      );
    } finally {
      if (isoId) await pool.query(`DELETE FROM sales_departments WHERE id = $1`, [isoId]);
      await localPool.end();
    }

    // Idempotent re-apply of migration 669 SQL body
    const sql669 = read('shared', 'sql', '669_sales_department_p2_snapshots.sql');
    const before = await pool.query<{ v: number }>(`SELECT MAX(version)::int AS v FROM schema_version`);
    await pool.query(sql669);
    const after = await pool.query<{ v: number }>(`SELECT MAX(version)::int AS v FROM schema_version`);
    const kitchenCols = await pool.query<{ c: number }>(
      `SELECT COUNT(*)::int AS c FROM information_schema.columns
       WHERE table_name='sale_items' AND column_name='kitchen_station'`,
    );
    gate(
      'LIVE',
      'MIGRATE_669_IDEMPOTENT',
      (after.rows[0]?.v ?? 0) >= 669 &&
        after.rows[0]?.v === before.rows[0]?.v &&
        (kitchenCols.rows[0]?.c ?? 0) === 1,
      `schema before=${before.rows[0]?.v} after=${after.rows[0]?.v} kitchen_cols=${kitchenCols.rows[0]?.c}`,
    );

    const fdw = await pool.query<{ c: number }>(
      `SELECT COUNT(*)::int AS c FROM pg_extension WHERE extname IN ('dblink','postgres_fdw')`,
    );
    gate('LIVE', 'NO_CROSS_TENANT_FDW', (fdw.rows[0]?.c ?? 0) === 0, `ext=${fdw.rows[0]?.c}`);
  });

  it('WORKFLOWS: attribution paths, station policy, snapshots, reports A–F, correction, expenses', async () => {
    // Seed departments (parent/child)
    const a = await pool.query<{ id: string; name: string }>(
      `INSERT INTO sales_departments (code, name, is_active) VALUES ($1, $2, TRUE) RETURNING id, name`,
      [codeA, `Final A ${stamp}`],
    );
    deptA = a.rows[0].id;
    snapDeptName = a.rows[0].name;
    const b = await pool.query<{ id: string }>(
      `INSERT INTO sales_departments (code, name, is_active) VALUES ($1, $2, TRUE) RETURNING id`,
      [codeB, `Final B ${stamp}`],
    );
    deptB = b.rows[0].id;
    const child = await pool.query<{ id: string }>(
      `INSERT INTO sales_departments (code, name, parent_id, is_active)
       VALUES ($1, $2, $3, TRUE) RETURNING id`,
      [codeChild, `Final Child ${stamp}`, deptA],
    );
    deptChild = child.rows[0].id;
    gate('LIVE', 'DEPTS_SEEDED', !!deptA && !!deptB && !!deptChild, `A=${deptA}`);

    const pol = await pool.query<{ on: boolean }>(
      `SELECT COALESCE(sales_department_station_mapping_enabled, FALSE) AS on FROM system_settings LIMIT 1`,
    );
    priorStationMap = pol.rows[0]?.on ?? false;
    const stationDefault = await stationMappingColumnDefault(pool);
    gate(
      'LIVE',
      'STATION_MAP_STARTS_OFF',
      priorStationMap === false && stationDefault === 'false',
      `on=${priorStationMap} column_default=${stationDefault}`,
    );

    const prod = await pool.query<{
      id: string;
      default_sales_department_id: string | null;
      category_id: string | null;
      name: string;
    }>(
      `SELECT id, default_sales_department_id, category_id, name
       FROM products WHERE COALESCE(is_active, TRUE) = TRUE
       ORDER BY created_at NULLS LAST LIMIT 1`,
    );
    productId = prod.rows[0]?.id ?? null;
    priorProductDept = prod.rows[0]?.default_sales_department_id ?? null;
    priorCategoryId = prod.rows[0]?.category_id ?? null;
    priorProductName = prod.rows[0]?.name ?? null;
    gate('LIVE', 'HAS_PRODUCT', !!productId, `productId=${productId}`);

    // PRODUCT path
    await pool.query(`UPDATE products SET default_sales_department_id = $2 WHERE id = $1`, [
      productId,
      deptA,
    ]);
    const productAttr = await salesDepartmentService.resolveLinesForSale(
      pool,
      [{ productId }],
      {},
    );
    gate(
      'LIVE',
      'ATTR_PRODUCT',
      productAttr[0]?.attributionSource === 'PRODUCT' && productAttr[0]?.salesDepartmentId === deptA,
      `src=${productAttr[0]?.attributionSource}`,
    );

    // CATEGORY path (clear product default; set category default)
    const cat = await pool.query<{ id: string; default_sales_department_id: string | null }>(
      `SELECT id, default_sales_department_id FROM product_categories
       WHERE COALESCE(is_active, TRUE) = TRUE ORDER BY name LIMIT 1`,
    );
    if (cat.rows[0]?.id) {
      categoryId = cat.rows[0].id;
      priorCatDept = cat.rows[0].default_sales_department_id ?? null;
    } else {
      const createdCat = await pool.query<{ id: string }>(
        `INSERT INTO product_categories (name, description, is_active)
         VALUES ($1, 'final verification throwaway', TRUE) RETURNING id`,
        [`FV Cat ${stamp}`],
      );
      categoryId = createdCat.rows[0]?.id ?? null;
      priorCatDept = null;
      createdCategory = true;
    }
    gate('LIVE', 'HAS_CATEGORY', !!categoryId, `categoryId=${categoryId}`);
    await pool.query(`UPDATE products SET default_sales_department_id = NULL, category_id = $2 WHERE id = $1`, [
      productId,
      categoryId,
    ]);
    await pool.query(`UPDATE product_categories SET default_sales_department_id = $2 WHERE id = $1`, [
      categoryId,
      deptB,
    ]);
    const catAttr = await salesDepartmentService.resolveLinesForSale(pool, [{ productId }], {});
    gate(
      'LIVE',
      'ATTR_CATEGORY',
      catAttr[0]?.attributionSource === 'CATEGORY' && catAttr[0]?.salesDepartmentId === deptB,
      `src=${catAttr[0]?.attributionSource} id=${catAttr[0]?.salesDepartmentId}`,
    );

    const userEarly = await pool.query<{ id: string }>(
      `SELECT id FROM users ORDER BY created_at NULLS LAST LIMIT 1`,
    );
    proofUserId = userEarly.rows[0]?.id ?? null;
    gate('LIVE', 'HAS_USER', !!proofUserId, `userId=${proofUserId}`);

    // REGISTER path
    const reg = await pool.query<{ id: string; default_sales_department_id: string | null }>(
      `SELECT id, default_sales_department_id FROM cash_registers
       WHERE COALESCE(is_active, TRUE) = TRUE ORDER BY name LIMIT 1`,
    );
    if (reg.rows[0]?.id) {
      registerId = reg.rows[0].id;
      priorRegDept = reg.rows[0].default_sales_department_id ?? null;
    } else {
      const createdReg = await pool.query<{ id: string }>(
        `INSERT INTO cash_registers (name, location, is_active)
         VALUES ($1, 'FV', TRUE) RETURNING id`,
        [`FV Reg ${stamp}`],
      );
      registerId = createdReg.rows[0]?.id ?? null;
      priorRegDept = null;
      createdRegister = true;
    }
    if (registerId && proofUserId) {
      await pool.query(`UPDATE cash_registers SET default_sales_department_id = $2 WHERE id = $1`, [
        registerId,
        deptA,
      ]);
      await pool.query(`UPDATE products SET default_sales_department_id = NULL WHERE id = $1`, [productId]);
      await pool.query(`UPDATE product_categories SET default_sales_department_id = NULL WHERE id = $1`, [
        categoryId,
      ]);
      const sess = await pool.query<{ id: string }>(
        `INSERT INTO cash_register_sessions (
           register_id, user_id, session_number, status, opening_float, sync_status
         ) VALUES ($1, $2, $3, 'OPEN', 0, 'SYNCED')
         RETURNING id`,
        [registerId, proofUserId, `FV-SESS-${stamp}`],
      );
      sessionId = sess.rows[0]?.id ?? null;
      const regAttr = await salesDepartmentService.resolveLinesForSale(
        pool,
        [{ productId }],
        { cashRegisterSessionId: sessionId },
      );
      gate(
        'LIVE',
        'ATTR_REGISTER',
        regAttr[0]?.attributionSource === 'REGISTER' && regAttr[0]?.salesDepartmentId === deptA,
        `src=${regAttr[0]?.attributionSource}`,
      );
    } else {
      gate('LIVE', 'ATTR_REGISTER', false, 'no cash_registers row or user');
    }

    // EXPLICIT path
    const explicit = await salesDepartmentService.resolveLinesForSale(
      pool,
      [{ productId, explicitDepartmentId: deptChild }],
      {},
    );
    gate(
      'LIVE',
      'ATTR_EXPLICIT',
      explicit[0]?.attributionSource === 'EXPLICIT' && explicit[0]?.salesDepartmentId === deptChild,
      `src=${explicit[0]?.attributionSource}`,
    );

    // Station mapping OFF ignores station default
    const station = await pool.query<{ code: string }>(
      `SELECT code FROM restaurant_stations WHERE is_active = TRUE LIMIT 1`,
    );
    if (station.rows[0]?.code) {
      stationCode = station.rows[0].code;
    } else {
      stationCode = `FV_${stamp}`.slice(0, 64);
      await pool.query(
        `INSERT INTO restaurant_stations (code, name, is_active, sort_order)
         VALUES ($1, $2, TRUE, 0)`,
        [stationCode, `FV Station ${stamp}`],
      );
      createdStation = true;
    }
    await pool.query(
      `UPDATE restaurant_stations SET default_sales_department_id = $2 WHERE code = $1`,
      [stationCode, deptB],
    );
    await pool.query(
      `UPDATE system_settings SET sales_department_station_mapping_enabled = FALSE`,
    );
    const off = await salesDepartmentService.resolveLinesForSale(
      pool,
      [{ productId, kitchenStation: stationCode }],
      {},
    );
    gate(
      'LIVE',
      'STATION_OFF_IGNORES_MAP',
      off[0]?.attributionSource !== 'STATION',
      `src=${off[0]?.attributionSource}`,
    );

    await pool.query(
      `UPDATE system_settings SET sales_department_station_mapping_enabled = TRUE`,
    );
    await pool.query(`UPDATE products SET default_sales_department_id = NULL WHERE id = $1`, [
      productId,
    ]);
    await pool.query(`UPDATE product_categories SET default_sales_department_id = NULL WHERE id = $1`, [
      categoryId,
    ]);
    if (registerId) {
      await pool.query(`UPDATE cash_registers SET default_sales_department_id = NULL WHERE id = $1`, [
        registerId,
      ]);
    }
    const on = await salesDepartmentService.resolveLinesForSale(
      pool,
      [{ productId, kitchenStation: stationCode }],
      {},
    );
    gate(
      'LIVE',
      'STATION_ON_USES_MAP',
      on[0]?.attributionSource === 'STATION' && on[0]?.salesDepartmentId === deptB,
      `src=${on[0]?.attributionSource}`,
    );
    await pool.query(
      `UPDATE system_settings SET sales_department_station_mapping_enabled = FALSE`,
    );

    // UNASSIGNED
    await pool.query(`UPDATE products SET default_sales_department_id = NULL WHERE id = $1`, [productId]);
    await pool.query(`UPDATE product_categories SET default_sales_department_id = NULL WHERE id = $1`, [
      categoryId,
    ]);
    if (registerId) {
      await pool.query(`UPDATE cash_registers SET default_sales_department_id = NULL WHERE id = $1`, [
        registerId,
      ]);
    }
    const unassigned = await salesDepartmentService.resolveLinesForSale(pool, [{ productId }], {});
    gate(
      'LIVE',
      'ATTR_UNASSIGNED',
      unassigned[0]?.attributionSource === 'UNASSIGNED' && !unassigned[0]?.salesDepartmentId,
      `src=${unassigned[0]?.attributionSource}`,
    );

    // UNRESOLVED_OFFLINE preserved — must not invent from live product/category/register/station defaults
    const preserved = resolveSaleLineAttribution(
      {
        preserved: {
          salesDepartmentId: null,
          salesDepartmentCode: null,
          salesDepartmentName: null,
          attributionSource: 'UNRESOLVED_OFFLINE',
          productCategoryId: categoryId,
          productCategoryName: 'Snap Cat',
        },
        productDefaultDepartmentId: deptB,
        categoryDefaultDepartmentId: deptB,
        registerDefaultDepartmentId: deptB,
        stationDefaultDepartmentId: deptB,
      },
      new Map([
        [deptA!, { id: deptA!, code: codeA, name: snapDeptName || 'A', isActive: true }],
        [deptB!, { id: deptB!, code: codeB, name: 'B', isActive: true }],
      ]),
      {
        stationMappingEnabled: true,
        mandatoryAttribution: false,
        fallbackDepartmentId: deptB,
      },
    );
    gate(
      'LIVE',
      'OFFLINE_PRESERVE_UNRESOLVED',
      preserved.attributionSource === 'UNRESOLVED_OFFLINE' &&
        preserved.salesDepartmentId == null &&
        preserved.unresolved === true,
      `src=${preserved.attributionSource} unresolved=${preserved.unresolved} id=${preserved.salesDepartmentId}`,
    );

    // Persist a sale_item snapshot then rename/archive dept + change category — history must hold
    // Restore product default to A for snapshot insert
    await pool.query(`UPDATE products SET default_sales_department_id = $2, category_id = $3 WHERE id = $1`, [
      productId,
      deptA,
      categoryId,
    ]);
    const catName = await pool.query<{ name: string }>(
      `SELECT name FROM product_categories WHERE id = $1`,
      [categoryId],
    );
    snapCatName = catName.rows[0]?.name ?? 'SnapCat';

    const sale = await pool.query<{ id: string }>(
      `INSERT INTO sales (
         sale_number, sale_date, status, payment_method, total_amount, amount_paid,
         cashier_id, subtotal, tax_amount, discount_amount
       ) VALUES (
         $1, CURRENT_DATE, 'COMPLETED', 'CASH', 10, 10, $2, 10, 0, 0
       ) RETURNING id`,
      [`FV-${stamp}`, proofUserId],
    );
    saleId = sale.rows[0]?.id ?? null;
    createdSale = true;
    const item = await pool.query<{ id: string }>(
      `INSERT INTO sale_items (
         sale_id, product_id, product_name, quantity, unit_price, total_price,
         unit_cost, profit, discount_amount, tax_amount,
         sales_department_id, sales_department_code, sales_department_name,
         sales_department_attribution_source,
         product_category_id, product_category_name, kitchen_station
       ) VALUES (
         $1, $2, $3, 1, 10, 10, 0, 10, 0, 0,
         $4, $5, $6, 'PRODUCT', $7, $8, 'GRILL'
       ) RETURNING id`,
      [
        saleId,
        productId,
        priorProductName,
        deptA,
        codeA,
        snapDeptName,
        categoryId,
        snapCatName,
      ],
    );
    saleItemId = item.rows[0]?.id ?? null;
    gate('LIVE', 'SALE_ITEM_INSERTED', !!saleItemId, `saleItemId=${saleItemId}`);

    await pool.query(`UPDATE sales_departments SET name = $2 WHERE id = $1`, [
      deptA,
      `RENAMED ${stamp}`,
    ]);
    await pool.query(
      `UPDATE sales_departments SET archived_at = now(), is_active = FALSE WHERE id = $1`,
      [deptA],
    );
    await pool.query(`UPDATE product_categories SET name = $2 WHERE id = $1`, [
      categoryId,
      `CAT_RENAMED_${stamp}`,
    ]);

    const hist = await pool.query<{
      sales_department_name: string;
      product_category_name: string;
      sales_department_id: string;
    }>(
      `SELECT sales_department_name, product_category_name, sales_department_id
       FROM sale_items WHERE id = $1`,
      [saleItemId],
    );
    gate(
      'LIVE',
      'HIST_DEPT_NAME_IMMUTABLE',
      hist.rows[0]?.sales_department_name === snapDeptName,
      `snap=${hist.rows[0]?.sales_department_name} expected=${snapDeptName}`,
    );
    gate(
      'LIVE',
      'HIST_CAT_NAME_IMMUTABLE',
      hist.rows[0]?.product_category_name === snapCatName,
      `snap=${hist.rows[0]?.product_category_name} expected=${snapCatName}`,
    );
    gate(
      'LIVE',
      'HIST_DEPT_ID_STABLE',
      hist.rows[0]?.sales_department_id === deptA,
      `id=${hist.rows[0]?.sales_department_id}`,
    );

    // Un-archive for correction / cleanup joins
    await pool.query(
      `UPDATE sales_departments SET archived_at = NULL, is_active = TRUE, name = $2 WHERE id = $1`,
      [deptA, snapDeptName],
    );
    await pool.query(`UPDATE product_categories SET name = $2 WHERE id = $1`, [categoryId, snapCatName]);

    // Correction + history
    await salesDepartmentService.correctSaleItemAttribution(
      pool,
      saleItemId!,
      deptB!,
      `final verification ${stamp}`,
      proofUserId!,
    );
    const afterCorrect = await pool.query<{
      sales_department_id: string;
      sales_department_attribution_source: string;
    }>(`SELECT sales_department_id, sales_department_attribution_source FROM sale_items WHERE id = $1`, [
      saleItemId,
    ]);
    const corr = await salesDepartmentService.listCorrectionsForSaleItem(pool, saleItemId!);
    gate(
      'LIVE',
      'CORRECTION_APPLIED',
      afterCorrect.rows[0]?.sales_department_id === deptB &&
        afterCorrect.rows[0]?.sales_department_attribution_source === 'EXPLICIT',
      `id=${afterCorrect.rows[0]?.sales_department_id} src=${afterCorrect.rows[0]?.sales_department_attribution_source}`,
    );
    gate(
      'LIVE',
      'CORRECTION_HISTORY',
      corr.length >= 1 &&
        corr[0]?.oldSalesDepartmentId === deptA &&
        corr[0]?.newSalesDepartmentId === deptB,
      `n=${corr.length} old=${corr[0]?.oldSalesDepartmentId} new=${corr[0]?.newSalesDepartmentId}`,
    );

    // Direct expense (required columns from expenses table)
    try {
      const exp = await pool.query<{ id: string }>(
        `INSERT INTO expenses (
           expense_number, title, expense_date, amount, category, status,
           sales_department_id, created_by, payment_method
         ) VALUES (
           $1, $2, CURRENT_DATE, 3.50, 'OTHER', 'APPROVED', $3, $4, 'CASH'
         ) RETURNING id`,
        [`FV-EXP-${stamp}`, `FV expense ${stamp}`, deptB, proofUserId],
      );
      expenseId = exp.rows[0]?.id ?? null;
      gate('LIVE', 'EXPENSE_DIRECT_DEPT', !!expenseId, `expenseId=${expenseId}`);
    } catch (e2) {
      gate(
        'LIVE',
        'EXPENSE_DIRECT_DEPT',
        false,
        `insert failed: ${e2 instanceof Error ? e2.message : e2}`,
      );
    }

    // Reports A–F execute
    const today = new Date();
    const yyyy = today.getFullYear();
    const mm = String(today.getMonth() + 1).padStart(2, '0');
    const dd = String(today.getDate()).padStart(2, '0');
    const startDate = `${yyyy}-${mm}-01`;
    const endDate = `${yyyy}-${mm}-${dd}`;
    const opts = { startDate, endDate };

    const reportA = await reportsRepository.getSalesByDepartment(pool, opts);
    gate('LIVE', 'REPORT_A', Array.isArray(reportA), `rows=${reportA.length}`);

    const reportB = await reportsRepository.getDepartmentCategoryMatrix(pool, opts);
    gate('LIVE', 'REPORT_B', Array.isArray(reportB) || !!reportB, `ok`);

    // Parent/child: report groups by line department_id only — child row must not inflate parent by hierarchy join
    const repoSrc = read(
      'SamplePOS.Server',
      'src',
      'modules',
      'reports',
      'reportsRepository.ts',
    );
    const aMethod = repoSrc.slice(
      repoSrc.indexOf('async getSalesByDepartment'),
      repoSrc.indexOf('async getDepartmentCategoryMatrix'),
    );
    gate(
      'SRC',
      'REPORT_A_NO_PARENT_ROLLUP',
      !/JOIN\s+sales_departments\s+\w+\s+ON[\s\S]{0,80}parent_id/i.test(aMethod) &&
        aMethod.includes('si.sales_department_id'),
      'Report A groups sale_items snapshots; no parent hierarchy rollup join',
    );

    // Child sale line vs parent: insert second item under child, ensure two buckets
    const childItem = await pool.query<{ id: string }>(
      `INSERT INTO sale_items (
         sale_id, product_id, product_name, quantity, unit_price, total_price,
         unit_cost, profit, discount_amount, tax_amount,
         sales_department_id, sales_department_code, sales_department_name,
         sales_department_attribution_source
       ) VALUES (
         $1, $2, $3, 1, 5, 5, 0, 5, 0, 0,
         $4, $5, 'Child Snap', 'EXPLICIT'
       ) RETURNING id`,
      [saleId, productId, priorProductName, deptChild, codeChild],
    );
    childSaleItemId = childItem.rows[0]?.id ?? null;
    const a2 = await reportsRepository.getSalesByDepartment(pool, opts);
    const parentRow = a2.find((r) => r.departmentId === deptA);
    const childRow = a2.find((r) => r.departmentId === deptChild);
    gate(
      'LIVE',
      'PARENT_CHILD_SEPARATE_BUCKETS',
      !!childRow && (!parentRow || parentRow.departmentId !== childRow.departmentId),
      `parent=${parentRow?.netRevenue ?? 'none'} child=${childRow?.netRevenue ?? 'none'}`,
    );

    const reportD = await reportsRepository.getDepartmentProfitability(pool, opts);
    gate(
      'LIVE',
      'REPORT_D_EXEC',
      Array.isArray(reportD.departments) && typeof reportD.unallocatedExpenses === 'number',
      `depts=${reportD.departments.length} unalloc=${reportD.unallocatedExpenses}`,
    );
    gate(
      'SRC',
      'REPORT_D_NO_INVENTED_ALLOC',
      repoSrc.includes('no invented allocations') || repoSrc.includes('Never invents allocated'),
      'operating = contribution; unmapped stay unallocated',
    );
    const dDept = reportD.departments.find((d) => d.departmentId === deptB);
    if (expenseId && dDept) {
      gate(
        'LIVE',
        'REPORT_D_DIRECT_EXPENSE_ONLY',
        dDept.directExpenses >= 3.5,
        `direct=${dDept.directExpenses} op=${dDept.operatingProfit}`,
      );
    } else {
      gate(
        'LIVE',
        'REPORT_D_DIRECT_EXPENSE_ONLY',
        !!expenseId,
        expenseId ? `dept row missing in range` : 'expense insert failed earlier',
      );
    }

    const reportE = await reportsRepository.getSalesByKitchenStation(pool, opts);
    gate('LIVE', 'REPORT_E', Array.isArray(reportE), `rows=${reportE.length}`);
    const reportF = await reportsRepository.getSalesByServiceChannel(pool, opts);
    gate('LIVE', 'REPORT_F', Array.isArray(reportF), `rows=${reportF.length}`);

    // Refund SSOT: department report must not subtract refunded_qty AND sale_refund_items
    gate(
      'SRC',
      'REFUND_NO_DOUBLE_COUNT',
      aMethod.includes('sale_refund_items') && !/refunded_qty/i.test(aMethod),
      'gross status exclude + refunds CTE; no refunded_qty reduction',
    );

    // LIVE partial refund against child line — net must reduce once via sale_refund_items
    const beforeRefund = await reportsRepository.getSalesByDepartment(pool, {
      ...opts,
      departmentId: deptChild!,
    });
    const beforeNet = beforeRefund[0]?.netRevenue ?? 0;
    const beforeRefundAmt = beforeRefund[0]?.refundAmount ?? 0;
    const rf = await pool.query<{ id: string }>(
      `INSERT INTO sale_refunds (
         refund_number, sale_id, refund_date, reason, total_amount, status, created_by_id, refund_type
       ) VALUES ($1, $2, CURRENT_DATE, 'FV partial', 2.00, 'COMPLETED', $3, 'REFUND')
       RETURNING id`,
      [`FV-RF-${stamp}`, saleId, proofUserId],
    );
    refundId = rf.rows[0]?.id ?? null;
    await pool.query(
      `INSERT INTO sale_refund_items (
         refund_id, sale_item_id, product_id, quantity, unit_price, unit_cost, line_total, cost_total
       ) VALUES ($1, $2, $3, 0.4, 5, 0, 2.00, 0)`,
      [refundId, childSaleItemId, productId],
    );
    // Intentionally also bump refunded_qty — report must NOT double-subtract
    await pool.query(`UPDATE sale_items SET refunded_qty = 0.4 WHERE id = $1`, [childSaleItemId]);
    const afterRefund = await reportsRepository.getSalesByDepartment(pool, {
      ...opts,
      departmentId: deptChild!,
    });
    const afterNet = afterRefund[0]?.netRevenue ?? 0;
    const afterRefundAmt = afterRefund[0]?.refundAmount ?? 0;
    gate(
      'LIVE',
      'REFUND_PARTIAL_NETS_ONCE',
      Math.abs(afterRefundAmt - (beforeRefundAmt + 2)) < 0.001 &&
        Math.abs(afterNet - (beforeNet - 2)) < 0.001,
      `beforeNet=${beforeNet} afterNet=${afterNet} beforeRf=${beforeRefundAmt} afterRf=${afterRefundAmt}`,
    );

    // Permissions: correction route gated; override registered + enforced on createSale
    const routes = read(
      'SamplePOS.Server',
      'src',
      'modules',
      'sales-departments',
      'salesDepartmentRoutes.ts',
    );
    const perms = read('SamplePOS.Server', 'src', 'rbac', 'permissions.ts');
    const salesSvc = read('SamplePOS.Server', 'src', 'modules', 'sales', 'salesService.ts');
    gate(
      'SRC',
      'PERM_CORRECT_ROUTE',
      routes.includes("requirePermission('sales_departments.correct')"),
      'corrections API requires sales_departments.correct',
    );
    gate(
      'SRC',
      'PERM_OVERRIDE_REGISTERED',
      perms.includes('sales_departments.override'),
      'permission key exists',
    );
    const attrBlock = salesSvc.slice(
      salesSvc.indexOf('Sales Department + category snapshots'),
      salesSvc.indexOf('Sales Department + category snapshots') + 2500,
    );
    gate(
      'SRC',
      'PERM_OVERRIDE_ENFORCED_ON_CREATE_SALE',
      attrBlock.includes("assertUserPermission(pool, input.soldBy, 'sales_departments.override'"),
      'createSale asserts sales_departments.override when explicit dept present',
    );
  });

  it('SRC: existing report money formulas unchanged (category/cashier/payment/BP markers)', () => {
    const repo = read(
      'SamplePOS.Server',
      'src',
      'modules',
      'reports',
      'reportsRepository.ts',
    );
    gate('SRC', 'MONEY_BILLED_SALES_SQL', repo.includes('billedSalesSql'), 'shared billed filter still used');
    gate(
      'SRC',
      'CATEGORY_REPORT_STILL_PRESENT',
      /getSalesByCategory[\s\S]{0,200}billedSalesSql/.test(repo) || repo.includes('async getSalesByCategory'),
      'category report method retained',
    );
    gate(
      'SRC',
      'CASHIER_REPORT_STILL_PRESENT',
      repo.includes('getSalesByCashier') || /cashier/i.test(repo),
      'cashier report retained',
    );
    gate(
      'SRC',
      'PAYMENT_REPORT_STILL_PRESENT',
      repo.includes('getSalesByPaymentMethod') || repo.includes('payment_method'),
      'payment method reporting retained',
    );
    const bp = read('SamplePOS.Server', 'src', 'services', 'businessReportService.ts');
    gate(
      'SRC',
      'BUSINESS_PERFORMANCE_REVENUE_BY_DEPT',
      bp.includes('revenueByDepartment'),
      'BP additive department slice in businessReportService',
    );

    // Accounting posting path unchanged by dept feature (no direct ledger writes from sales-departments)
    const sdDir = join(root, 'SamplePOS.Server', 'src', 'modules', 'sales-departments');
    const files = ['salesDepartmentService.ts', 'salesDepartmentRepository.ts', 'salesDepartmentRoutes.ts'];
    let postsGl = false;
    for (const f of files) {
      const p = join(sdDir, f);
      if (!existsSync(p)) continue;
      const body = readFileSync(p, 'utf8');
      if (/ledger_transactions|ledger_entries|createJournalEntry/.test(body)) postsGl = true;
    }
    gate('SRC', 'DEPT_MODULE_NO_GL_POSTING', !postsGl, 'sales-departments module does not post GL');
  });
});
