/**
 * LIVE assignment + removal guard — one rule across every path:
 *  - an archived/inactive Sales Department cannot be assigned as a default or fallback
 *    (product, category, register, kitchen station, policy), on create or update;
 *  - re-saving a value a row already holds stays allowed (legacy rows stay editable);
 *  - a department still configured as a default cannot be deactivated or deleted;
 *  - concurrent assign vs archive serialise on the department row (both orders).
 *
 * Local tenant DB only (TENANT_DATABASE_URL). Not production. Restores everything it touches.
 */
import pg from 'pg';
import { salesDepartmentService } from './salesDepartmentService.js';
import {
  acquireSalesDepartmentLiveLock,
  SALES_DEPARTMENT_LIVE_LOCK_TIMEOUT_MS,
} from './salesDepartmentsLiveLock.js';
import { salesDepartmentRepository } from './salesDepartmentRepository.js';
import { cashRegisterService } from '../cash-register/cashRegisterService.js';
import { restaurantService } from '../restaurant/restaurantService.js';
import * as pricingEngine from '../pricing/pricingEngineService.js';
import * as productService from '../products/productService.js';

const TENANT_URL =
  process.env.TENANT_DATABASE_URL ||
  'postgresql://postgres:password@localhost:5432/pos_tenant_acme_store';

type Gate = { id: string; ok: boolean; detail: string };
const gates: Gate[] = [];
const skipped: string[] = [];

function gate(id: string, ok: boolean, detail: string): void {
  gates.push({ id, ok, detail });
  expect({ id, ok, detail }).toEqual({ id, ok: true, detail });
}

async function errorOf(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('Sales Departments ASSIGNMENT GUARD live evidence', () => {
  let pool: pg.Pool;
  const stamp = Date.now().toString(36).toUpperCase();
  const deptIds: string[] = [];
  const restore: Array<{ sql: string; params: unknown[] }> = [];

  async function newDept(tag: string): Promise<string> {
    const r = await pool.query<{ id: string }>(
      `INSERT INTO sales_departments (code, name, is_active) VALUES ($1, $2, TRUE) RETURNING id`,
      [`${tag}_${stamp}`, `Assign Guard ${tag} ${stamp}`]
    );
    deptIds.push(r.rows[0].id);
    return r.rows[0].id;
  }

  async function snapshotRow(table: string, column: string, id: string): Promise<unknown> {
    const r = await pool.query(`SELECT ${column} AS v FROM ${table} WHERE id = $1`, [id]);
    restore.unshift({ sql: `UPDATE ${table} SET ${column} = $2 WHERE id = $1`, params: [id, r.rows[0]?.v ?? null] });
    return r.rows[0]?.v ?? null;
  }

  let releaseLiveLock: (() => Promise<void>) | null = null;

  beforeAll(async () => {
    releaseLiveLock = await acquireSalesDepartmentLiveLock(TENANT_URL);
    pool = new pg.Pool({ connectionString: TENANT_URL });
  }, SALES_DEPARTMENT_LIVE_LOCK_TIMEOUT_MS);

  afterAll(async () => {
    const passed = gates.filter((g) => g.ok).length;
    // eslint-disable-next-line no-console
    console.log(
      `SALES_DEPT_ASSIGNMENT_GUARD ${passed}/${gates.length} PASS` +
        (skipped.length ? ` | SKIPPED (no fixture): ${skipped.join(', ')}` : '')
    );
    try {
      for (const r of restore) await pool.query(r.sql, r.params);
      const fb = await pool.query<{ f: string | null }>(
        `SELECT sales_department_fallback_id AS f FROM system_settings LIMIT 1`
      );
      if (fb.rows[0]?.f && deptIds.includes(fb.rows[0].f)) {
        await pool.query(`UPDATE system_settings SET sales_department_fallback_id = NULL`);
      }
    } catch (e) {
      console.warn('assignment-guard restore:', e instanceof Error ? e.message : e);
    }
    for (const id of deptIds) {
      try {
        await pool.query(`DELETE FROM sales_departments WHERE id = $1`, [id]);
      } catch (e) {
        console.warn('assignment-guard cleanup:', e instanceof Error ? e.message : e);
      }
    }
    await pool.end();
    await releaseLiveLock?.();
  });

  it('rejects archived assignments everywhere, blocks deactivate/delete, serialises races', async () => {
    const schema = await pool.query<{ v: number }>(`SELECT MAX(version)::int AS v FROM schema_version`);
    gate('SCHEMA_GTE_669', (schema.rows[0]?.v ?? 0) >= 669, `schema=${schema.rows[0]?.v}`);

    const live = await newDept('LIVE');
    const archived = await newDept('ARCH');
    const adminId = (await pool.query<{ id: string }>(`SELECT id FROM users ORDER BY created_at LIMIT 1`)).rows[0]?.id;
    const auditCtx = { userId: adminId, userName: 'assignment-guard-test' };
    const since = (await pool.query<{ t: string }>(`SELECT NOW() AS t`)).rows[0].t;
    await salesDepartmentService.archive(pool, archived, auditCtx);
    const archAudit = await pool.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM audit_log
       WHERE entity_type = 'SALES_DEPARTMENT' AND entity_id = $1 AND action = 'DELETE' AND created_at >= $2`,
      [archived, since]
    );
    gate('ARCHIVE_AUDIT_WRITTEN', archAudit.rows[0].n === 1, `rows=${archAudit.rows[0].n}`);

    const prod = await pool.query<{ id: string }>(`SELECT id FROM products ORDER BY created_at LIMIT 1`);
    const cat = await pool.query<{ id: string }>(`SELECT id FROM product_categories ORDER BY created_at LIMIT 1`);
    const regs = await pool.query<{ id: string }>(
      `SELECT id FROM cash_registers ORDER BY created_at LIMIT 2`
    );
    const st = await pool.query<{ id: string }>(`SELECT id FROM restaurant_stations ORDER BY created_at LIMIT 1`);
    const productId = prod.rows[0]?.id;
    const categoryId = cat.rows[0]?.id;
    const regA = regs.rows[0]?.id;
    const regB = regs.rows[1]?.id;
    const stationId = st.rows[0]?.id;
    gate('HAS_PRODUCT', !!productId, `productId=${productId}`);

    // ---- Assigning an archived department is rejected on every path ----
    const fbBefore = (await salesDepartmentService.getPolicy(pool)).fallbackDepartmentId;
    const fbErr = await errorOf(salesDepartmentService.updatePolicy(pool, { fallbackDepartmentId: archived }));
    const fbAfter = (await salesDepartmentService.getPolicy(pool)).fallbackDepartmentId;
    gate(
      'ARCHIVED_FALLBACK_REJECTED',
      !!fbErr && fbErr.includes('Fallback Sales Department must be an active') && fbAfter === fbBefore,
      `err=${fbErr} before=${fbBefore} after=${fbAfter}`
    );

    // Valid policy change is audited (audit_log.entity_id is UUID; policy uses entity_number)
    const polErr = await errorOf(
      salesDepartmentService.updatePolicy(pool, { fallbackDepartmentId: live }, auditCtx)
    );
    const polAudit = await pool.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM audit_log
       WHERE entity_type = 'SALES_DEPARTMENT' AND entity_number = 'SALES_DEPARTMENT_POLICY'
         AND created_at >= $1 AND action_details LIKE $2`,
      [since, `%${live}%`]
    );
    gate(
      'POLICY_CHANGE_AUDITED',
      polErr === null && polAudit.rows[0].n === 1,
      `err=${polErr} rows=${polAudit.rows[0].n}`
    );
    await salesDepartmentService.updatePolicy(pool, { fallbackDepartmentId: fbBefore });
    const fbRestored = (await salesDepartmentService.getPolicy(pool)).fallbackDepartmentId;
    gate('POLICY_RESTORED', fbRestored === fbBefore, `restored=${fbRestored} expected=${fbBefore}`);

    const prodBefore = await snapshotRow('products', 'default_sales_department_id', productId!);
    const prodErr = await errorOf(
      productService.updateProduct(productId!, { defaultSalesDepartmentId: archived } as never, pool)
    );
    const prodAfter = (
      await pool.query(`SELECT default_sales_department_id AS v FROM products WHERE id = $1`, [productId])
    ).rows[0]?.v ?? null;
    gate(
      'ARCHIVED_PRODUCT_UPDATE_REJECTED',
      !!prodErr && prodErr.includes('must be an active Sales Department') && prodAfter === prodBefore,
      `err=${prodErr} after=${prodAfter}`
    );

    const createSku = `AG-${stamp}`;
    const createErr = await errorOf(
      productService.createProduct(
        { sku: createSku, name: `Assign Guard ${stamp}`, defaultSalesDepartmentId: archived } as never,
        pool
      )
    );
    const createdRows = (await pool.query(`SELECT COUNT(*)::int AS n FROM products WHERE sku = $1`, [createSku]))
      .rows[0].n;
    gate(
      'ARCHIVED_PRODUCT_CREATE_REJECTED',
      !!createErr && createErr.includes('must be an active Sales Department') && createdRows === 0,
      `err=${createErr} rows=${createdRows}`
    );

    if (categoryId) {
      const before = await snapshotRow('product_categories', 'default_sales_department_id', categoryId);
      const err = await errorOf(
        pricingEngine.updateCategory(pool, categoryId, { defaultSalesDepartmentId: archived })
      );
      const after = (
        await pool.query(`SELECT default_sales_department_id AS v FROM product_categories WHERE id = $1`, [categoryId])
      ).rows[0]?.v ?? null;
      gate(
        'ARCHIVED_CATEGORY_REJECTED',
        !!err && err.includes('must be an active Sales Department') && after === before,
        `err=${err} after=${after}`
      );
    } else skipped.push('ARCHIVED_CATEGORY_REJECTED');

    if (regA) {
      const before = await snapshotRow('cash_registers', 'default_sales_department_id', regA);
      const err = await errorOf(
        cashRegisterService.updateRegister(regA, { defaultSalesDepartmentId: archived }, 'test', pool)
      );
      const after = (
        await pool.query(`SELECT default_sales_department_id AS v FROM cash_registers WHERE id = $1`, [regA])
      ).rows[0]?.v ?? null;
      gate(
        'ARCHIVED_REGISTER_UPDATE_REJECTED',
        !!err && err.includes('must be an active Sales Department') && after === before,
        `err=${err} after=${after}`
      );

      const regName = `AG REG ${stamp}`;
      const cErr = await errorOf(
        cashRegisterService.createRegister({ name: regName, defaultSalesDepartmentId: archived } as never, 'test', pool)
      );
      const n = (await pool.query(`SELECT COUNT(*)::int AS n FROM cash_registers WHERE name = $1`, [regName])).rows[0].n;
      gate(
        'ARCHIVED_REGISTER_CREATE_REJECTED',
        !!cErr && cErr.includes('must be an active Sales Department') && n === 0,
        `err=${cErr} rows=${n}`
      );
    } else skipped.push('ARCHIVED_REGISTER_*');

    if (stationId) {
      // Station writes require restaurant mode; enable it for this check and restore afterwards.
      const rm = await pool.query<{ v: boolean | null }>(
        `SELECT restaurant_mode_enabled AS v FROM system_settings LIMIT 1`
      );
      restore.push({
        sql: `UPDATE system_settings SET restaurant_mode_enabled = $1`,
        params: [rm.rows[0]?.v ?? false],
      });
      await pool.query(`UPDATE system_settings SET restaurant_mode_enabled = TRUE`);
      const before = await snapshotRow('restaurant_stations', 'default_sales_department_id', stationId);
      const err = await errorOf(
        restaurantService.updateStation(pool, stationId, { defaultSalesDepartmentId: archived })
      );
      const after = (
        await pool.query(`SELECT default_sales_department_id AS v FROM restaurant_stations WHERE id = $1`, [stationId])
      ).rows[0]?.v ?? null;
      if (err?.includes('Restaurant mode is disabled')) {
        skipped.push('ARCHIVED_STATION_* (restaurant mode off)');
      } else {
        gate(
          'ARCHIVED_STATION_UPDATE_REJECTED',
          !!err && err.includes('must be an active Sales Department') && after === before,
          `err=${err} after=${after}`
        );
        const code = `AG${stamp}`.slice(0, 20);
        const cErr = await errorOf(
          restaurantService.createStation(pool, { code, name: `AG ${stamp}`, defaultSalesDepartmentId: archived })
        );
        const n = (
          await pool.query(`SELECT COUNT(*)::int AS n FROM restaurant_stations WHERE name = $1`, [`AG ${stamp}`])
        ).rows[0].n;
        gate(
          'ARCHIVED_STATION_CREATE_REJECTED',
          !!cErr && cErr.includes('must be an active Sales Department') && n === 0,
          `err=${cErr} rows=${n}`
        );
      }
    } else skipped.push('ARCHIVED_STATION_*');

    // ---- Active assignment works; then deactivate / delete are blocked ----
    if (regA) {
      const okErr = await errorOf(
        cashRegisterService.updateRegister(regA, { defaultSalesDepartmentId: live }, 'test', pool)
      );
      const v = (
        await pool.query(`SELECT default_sales_department_id AS v FROM cash_registers WHERE id = $1`, [regA])
      ).rows[0]?.v;
      gate('ACTIVE_ASSIGNMENT_OK', okErr === null && v === live, `err=${okErr} v=${v}`);

      const deErr = await errorOf(salesDepartmentService.update(pool, live, { isActive: false }));
      const deRow = (await pool.query(`SELECT is_active FROM sales_departments WHERE id = $1`, [live])).rows[0];
      gate(
        'DEACTIVATE_BLOCKED_WHEN_DEFAULT',
        !!deErr && deErr.startsWith('Cannot deactivate') && deErr.includes('1 register') && deRow.is_active === true,
        `err=${deErr} is_active=${deRow.is_active}`
      );

      const delErr = await errorOf(salesDepartmentService.deleteIfUnused(pool, live));
      const stillRef = (
        await pool.query(`SELECT default_sales_department_id AS v FROM cash_registers WHERE id = $1`, [regA])
      ).rows[0]?.v;
      const stillExists = (await pool.query(`SELECT 1 FROM sales_departments WHERE id = $1`, [live])).rowCount;
      gate(
        'DELETE_BLOCKED_WHEN_DEFAULT_NO_SILENT_NULL',
        !!delErr && delErr.startsWith('Cannot delete') && stillRef === live && stillExists === 1,
        `err=${delErr} ref=${stillRef} exists=${stillExists}`
      );

      // Legacy row already pointing at an archived dept stays editable when the value is unchanged
      await pool.query(`UPDATE cash_registers SET default_sales_department_id = $2 WHERE id = $1`, [regA, archived]);
      const legacyErr = await errorOf(
        cashRegisterService.updateRegister(regA, { defaultSalesDepartmentId: archived }, 'test', pool)
      );
      gate('UNCHANGED_LEGACY_VALUE_ALLOWED', legacyErr === null, `err=${legacyErr}`);
      await pool.query(`UPDATE cash_registers SET default_sales_department_id = $2 WHERE id = $1`, [regA, live]);

      // Clear the reference → deactivate now allowed, reactivate
      await pool.query(`UPDATE cash_registers SET default_sales_department_id = NULL WHERE id = $1`, [regA]);
      const deOk = await errorOf(salesDepartmentService.update(pool, live, { isActive: false }));
      const reOk = await errorOf(salesDepartmentService.update(pool, live, { isActive: true }));
      gate('DEACTIVATE_OK_WHEN_UNREFERENCED', deOk === null && reOk === null, `de=${deOk} re=${reOk}`);
    }

    // ---- Race 1: assignment commits first → concurrent archive waits, then sees it ----
    const regRace = regB ?? regA;
    if (regRace) {
      await snapshotRow('cash_registers', 'default_sales_department_id', regRace);
      const raceDept = await newDept('RACE1');
      const x = await pool.connect();
      let archiveSettled = false;
      try {
        await x.query('BEGIN');
        await salesDepartmentService.assertAssignable(x, raceDept);
        await x.query(`UPDATE cash_registers SET default_sales_department_id = $2 WHERE id = $1`, [regRace, raceDept]);
        const archiveP = errorOf(salesDepartmentService.archive(pool, raceDept)).then(
          (e) => {
            archiveSettled = true;
            return e;
          }
        );
        await sleep(400);
        const waited = !archiveSettled;
        await x.query('COMMIT');
        const archErr = await archiveP;
        const row = (await pool.query(`SELECT archived_at FROM sales_departments WHERE id = $1`, [raceDept])).rows[0];
        gate(
          'RACE_ASSIGN_FIRST_ARCHIVE_WAITS_AND_REJECTS',
          waited && !!archErr && archErr.includes('1 register') && row.archived_at === null,
          `waited=${waited} err=${archErr} archived_at=${row.archived_at}`
        );
      } finally {
        x.release();
      }
      await pool.query(`UPDATE cash_registers SET default_sales_department_id = NULL WHERE id = $1`, [regRace]);

      // ---- Race 2: archive holds the row first → concurrent assignment waits, then rejects ----
      const raceDept2 = await newDept('RACE2');
      const y = await pool.connect();
      let assignSettled = false;
      try {
        await y.query('BEGIN');
        await salesDepartmentRepository.lockForRemoval(y, raceDept2);
        await salesDepartmentRepository.archive(y, raceDept2);
        const assignP = errorOf(
          cashRegisterService.updateRegister(regRace, { defaultSalesDepartmentId: raceDept2 }, 'test', pool)
        ).then((e) => {
          assignSettled = true;
          return e;
        });
        await sleep(400);
        const waited = !assignSettled;
        await y.query('COMMIT');
        const assignErr = await assignP;
        const v = (
          await pool.query(`SELECT default_sales_department_id AS v FROM cash_registers WHERE id = $1`, [regRace])
        ).rows[0]?.v ?? null;
        gate(
          'RACE_ARCHIVE_FIRST_ASSIGN_WAITS_AND_REJECTS',
          waited && !!assignErr && assignErr.includes('must be an active Sales Department') && v === null,
          `waited=${waited} err=${assignErr} v=${v}`
        );
      } finally {
        y.release();
      }
    } else skipped.push('RACE_*');
  }, 60_000);
});
