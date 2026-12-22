/**
 * LIVE full-refund runtime — Sales by Department must:
 *  - exclude REFUNDED sales from gross
 *  - count refund amount via sale_refund_items once
 *  - NOT also subtract refunded_qty (double-count guard)
 *
 * Local acme-store only. Not production.
 */
import pg from 'pg';
import { reportsRepository } from '../reports/reportsRepository.js';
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

describe('Sales Departments FULL REFUND live evidence', () => {
  let pool: pg.Pool;
  const stamp = Date.now().toString(36).toUpperCase();
  let deptId: string | null = null;
  let saleId: string | null = null;
  let saleItemId: string | null = null;
  let refundId: string | null = null;
  let productId: string | null = null;
  let userId: string | null = null;

  let releaseLiveLock: (() => Promise<void>) | null = null;

  beforeAll(async () => {
    releaseLiveLock = await acquireSalesDepartmentLiveLock(TENANT_URL);
    pool = new pg.Pool({ connectionString: TENANT_URL });
  }, SALES_DEPARTMENT_LIVE_LOCK_TIMEOUT_MS);

  afterAll(async () => {
    const passed = gates.filter((g) => g.ok).length;
    // eslint-disable-next-line no-console
    console.log(`SALES_DEPT_FULL_REFUND ${passed}/${gates.length} PASS`);
    try {
      if (refundId) {
        await pool.query(`DELETE FROM sale_refund_items WHERE refund_id = $1`, [refundId]);
        await pool.query(`DELETE FROM sale_refunds WHERE id = $1`, [refundId]);
      }
      if (saleId) {
        await pool.query(`DELETE FROM sale_items WHERE sale_id = $1`, [saleId]);
        await pool.query(`DELETE FROM sales WHERE id = $1`, [saleId]);
      }
      if (deptId) {
        await pool.query(`DELETE FROM sales_departments WHERE id = $1`, [deptId]);
      }
    } catch (e) {
      console.warn('full-refund cleanup:', e instanceof Error ? e.message : e);
    }
    await pool.end();
    await releaseLiveLock?.();
  });

  it('REFUNDED sale: gross excludes sale; refund CTE nets once; refunded_qty does not double-count', async () => {
    const schema = await pool.query<{ v: number }>(
      `SELECT MAX(version)::int AS v FROM schema_version`,
    );
    gate('SCHEMA_GTE_669', (schema.rows[0]?.v ?? 0) >= 669, `schema=${schema.rows[0]?.v}`);

    const dept = await pool.query<{ id: string }>(
      `INSERT INTO sales_departments (code, name, is_active)
       VALUES ($1, $2, TRUE) RETURNING id`,
      [`FR_${stamp}`, `Full Refund Dept ${stamp}`],
    );
    deptId = dept.rows[0].id;

    const prod = await pool.query<{ id: string; name: string }>(
      `SELECT id, name FROM products WHERE COALESCE(is_active, TRUE) = TRUE LIMIT 1`,
    );
    productId = prod.rows[0]?.id ?? null;
    gate('HAS_PRODUCT', !!productId, `productId=${productId}`);

    const user = await pool.query<{ id: string }>(
      `SELECT id FROM users ORDER BY created_at NULLS LAST LIMIT 1`,
    );
    userId = user.rows[0]?.id ?? null;
    gate('HAS_USER', !!userId, `userId=${userId}`);

    const sale = await pool.query<{ id: string }>(
      `INSERT INTO sales (
         sale_number, sale_date, status, payment_method, total_amount, amount_paid,
         cashier_id, subtotal, tax_amount, discount_amount
       ) VALUES (
         $1, CURRENT_DATE, 'COMPLETED', 'CASH', 20, 20, $2, 20, 0, 0
       ) RETURNING id`,
      [`FR-SALE-${stamp}`, userId],
    );
    saleId = sale.rows[0].id;

    const item = await pool.query<{ id: string }>(
      `INSERT INTO sale_items (
         sale_id, product_id, product_name, quantity, unit_price, total_price,
         unit_cost, profit, discount_amount, tax_amount,
         sales_department_id, sales_department_code, sales_department_name,
         sales_department_attribution_source
       ) VALUES (
         $1, $2, $3, 2, 10, 20, 0, 20, 0, 0,
         $4, $5, $6, 'PRODUCT'
       ) RETURNING id`,
      [saleId, productId, prod.rows[0].name, deptId, `FR_${stamp}`, `Full Refund Dept ${stamp}`],
    );
    saleItemId = item.rows[0].id;

    const today = new Date();
    const startDate = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-01`;
    const endDate = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const opts = { startDate, endDate, departmentId: deptId! };

    const before = await reportsRepository.getSalesByDepartment(pool, opts);
    const beforeGross = before[0]?.grossRevenue ?? 0;
    const beforeNet = before[0]?.netRevenue ?? 0;
    const beforeRefund = before[0]?.refundAmount ?? 0;
    gate('GROSS_INCLUDES_COMPLETED', beforeGross >= 20, `gross=${beforeGross}`);

    // Full refund document + mark sale REFUNDED (money SSOT path)
    const rf = await pool.query<{ id: string }>(
      `INSERT INTO sale_refunds (
         refund_number, sale_id, refund_date, reason, total_amount, status, created_by_id, refund_type
       ) VALUES ($1, $2, CURRENT_DATE, 'full refund proof', 20, 'COMPLETED', $3, 'REFUND')
       RETURNING id`,
      [`FR-RF-${stamp}`, saleId, userId],
    );
    refundId = rf.rows[0].id;
    await pool.query(
      `INSERT INTO sale_refund_items (
         refund_id, sale_item_id, product_id, quantity, unit_price, unit_cost, line_total, cost_total
       ) VALUES ($1, $2, $3, 2, 10, 0, 20, 0)`,
      [refundId, saleItemId, productId],
    );
    await pool.query(`UPDATE sale_items SET refunded_qty = 2 WHERE id = $1`, [saleItemId]);
    await pool.query(`UPDATE sales SET status = 'REFUNDED' WHERE id = $1`, [saleId]);

    const after = await reportsRepository.getSalesByDepartment(pool, opts);
    const afterGross = after[0]?.grossRevenue ?? 0;
    const afterNet = after[0]?.netRevenue ?? 0;
    const afterRefund = after[0]?.refundAmount ?? 0;

    // Gross must drop the REFUNDED sale (status exclude) — not leave it in gross
    gate(
      'GROSS_EXCLUDES_REFUNDED',
      Math.abs(afterGross - (beforeGross - 20)) < 0.001,
      `beforeGross=${beforeGross} afterGross=${afterGross}`,
    );
    // Refund CTE must still surface the 20 (FULL OUTER JOIN — refunds-only rows visible)
    gate(
      'REFUND_AMOUNT_ONCE',
      Math.abs(afterRefund - (beforeRefund + 20)) < 0.001,
      `beforeRf=${beforeRefund} afterRf=${afterRefund}`,
    );
    // beforeNet includes +20 gross. after: gross−20 and refunds+20 → net = beforeNet − 40.
    // refunded_qty must NOT cut gross further (would be −60 or worse).
    gate(
      'NET_MATH_NO_QTY_DOUBLE',
      Math.abs(afterNet - (beforeNet - 40)) < 0.001,
      `beforeNet=${beforeNet} afterNet=${afterNet} delta=${afterNet - beforeNet}`,
    );
    gate(
      'NO_REFUNDED_QTY_EXTRA_GROSS_CUT',
      Math.abs(afterGross - (beforeGross - 20)) < 0.001,
      `afterGross=${afterGross} expected=${beforeGross - 20}`,
    );
  });
});
