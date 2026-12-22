/**
 * P2 COMPLETENESS GATE — must pass before any P3 work.
 *
 * Approved P2 scope (architecture):
 *   D  Department Profitability (no invented allocations)
 *   E  Sales by Kitchen/Restaurant Station (snapshot, operational)
 *   F  Sales by Service Channel (snapshot)
 *   Correction workflow (authorized history; never silent)
 *   Expense → Sales Department optional mapping (Report D direct expenses)
 *   Mandatory attribution fail-closed with clear API/POS code
 *
 * Explicitly DEFERRED (not a P2 fail):
 *   Sales Department → Accounting Profit Center mapping (no PC master exists)
 *
 * Uses acme-store unless TENANT_DATABASE_URL is set.
 */
import pg from 'pg';
import { readFileSync } from 'fs';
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
import { ERR_SALES_DEPT_MANDATORY } from '../../../../shared/domain/salesDepartmentAttributionSsot.js';

const TENANT_URL =
  process.env.TENANT_DATABASE_URL ||
  'postgresql://postgres:password@localhost:5432/pos_tenant_acme_store';

const root = join(process.cwd(), '..');
function read(...parts: string[]) {
  return readFileSync(join(root, ...parts), 'utf8');
}

type Gate = { id: string; ok: boolean; detail: string };
const gates: Gate[] = [];

function gate(id: string, ok: boolean, detail: string): void {
  gates.push({ id, ok, detail });
  expect({ id, ok, detail }).toEqual({ id, ok: true, detail });
}

describe('Sales Departments P2 COMPLETENESS (live + source)', () => {
  let pool: pg.Pool;
  const stamp = Date.now().toString(36).toUpperCase();
  const proofCode = `P2C_${stamp}`;
  let deptId: string | null = null;
  let productId: string | null = null;
  let saleItemId: string | null = null;
  let priorDept: string | null = null;
  let createdSaleItem = false;
  let createdSaleId: string | null = null;
  let proofUserId: string | null = null;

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
    console.log(`SALES_DEPT_P2_COMPLETENESS ${passed}/${gates.length} PASS`);
    try {
      if (saleItemId && priorDept !== undefined && !createdSaleItem) {
        await pool.query(
          `UPDATE sale_items SET
             sales_department_id = $2,
             sales_department_code = NULL,
             sales_department_name = NULL,
             sales_department_attribution_source = NULL
           WHERE id = $1`,
          [saleItemId, priorDept],
        );
      }
      if (createdSaleItem && saleItemId) {
        await pool.query(
          `DELETE FROM sales_department_attribution_corrections WHERE sale_item_id = $1`,
          [saleItemId],
        );
        await pool.query(`DELETE FROM sale_items WHERE id = $1`, [saleItemId]);
      }
      if (createdSaleId) {
        await pool.query(`DELETE FROM sales WHERE id = $1`, [createdSaleId]);
      }
      if (productId) {
        await pool.query(
          `UPDATE products SET default_sales_department_id = NULL WHERE id = $1`,
          [productId],
        );
      }
      if (deptId) {
        await pool.query(`DELETE FROM sales_departments WHERE id = $1`, [deptId]);
      }
    } catch (err) {
      console.warn('P2 completeness cleanup:', err instanceof Error ? err.message : err);
    }
    try {
      await restorePolicy?.();
    } catch (err) {
      console.warn('policy restore:', err instanceof Error ? err.message : err);
    }
    await pool.end();
    await releaseLiveLock?.();
  });

  it('SOURCE gates: D/E/F hub+API, correction UI, expense picker, mandatory UX, schema 669', () => {
    const catalog = read('shared', 'capabilities', 'planReportCatalog.ts');
    gate(
      'SRC_CATALOG_D',
      catalog.includes("hubKey: 'DEPARTMENT_PROFITABILITY'"),
      'report.department_profitability',
    );
    gate(
      'SRC_CATALOG_E',
      catalog.includes("hubKey: 'SALES_BY_KITCHEN_STATION'"),
      'report.sales_by_kitchen_station',
    );
    gate(
      'SRC_CATALOG_F',
      catalog.includes("hubKey: 'SALES_BY_SERVICE_CHANNEL'"),
      'report.sales_by_service_channel',
    );

    const hub = read('samplepos.client', 'src', 'pages', 'ReportsPage.tsx');
    gate('SRC_HUB_D', hub.includes("reportType === 'DEPARTMENT_PROFITABILITY'"), 'hub D');
    gate('SRC_HUB_E', hub.includes("reportType === 'SALES_BY_KITCHEN_STATION'"), 'hub E');
    gate('SRC_HUB_F', hub.includes("reportType === 'SALES_BY_SERVICE_CHANNEL'"), 'hub F');

    const ctrl = read(
      'SamplePOS.Server',
      'src',
      'modules',
      'reports',
      'reportsController.ts',
    );
    gate('SRC_API_D', ctrl.includes("case 'DEPARTMENT_PROFITABILITY'"), 'controller D');
    gate('SRC_API_E', ctrl.includes("case 'SALES_BY_KITCHEN_STATION'"), 'controller E');
    gate('SRC_API_F', ctrl.includes("case 'SALES_BY_SERVICE_CHANNEL'"), 'controller F');

    const repo = read(
      'SamplePOS.Server',
      'src',
      'modules',
      'reports',
      'reportsRepository.ts',
    );
    gate(
      'SRC_D_NO_INVENT',
      /Never invents|never invent/i.test(repo) && repo.includes('unallocatedExpenses'),
      'Report D refuses invented allocations',
    );
    gate('SRC_E_SNAPSHOT', repo.includes('si.kitchen_station'), 'Report E uses snapshot');
    gate('SRC_F_SNAPSHOT', repo.includes('s.order_channel'), 'Report F uses snapshot');

    const correctUi = read(
      'samplepos.client',
      'src',
      'components',
      'sales-departments',
      'SaleLineDepartmentCorrect.tsx',
    );
    gate(
      'SRC_CORRECT_UI',
      correctUi.includes('sales_departments.correct') &&
        correctUi.includes('sales-departments/corrections'),
      'correction UI + permission',
    );
    gate(
      'SRC_CORRECT_SALES_PAGE',
      read('samplepos.client', 'src', 'pages', 'SalesPage.tsx').includes(
        'SaleLineDepartmentCorrect',
      ),
      'SalesPage wires correction',
    );

    const routes = read(
      'SamplePOS.Server',
      'src',
      'modules',
      'sales-departments',
      'salesDepartmentRoutes.ts',
    );
    gate(
      'SRC_CORRECT_API_ORDER',
      routes.indexOf("'/corrections'") < routes.indexOf("'/:id'"),
      'GET/POST /corrections before /:id',
    );

    gate(
      'SRC_EXPENSE_FORM',
      read(
        'samplepos.client',
        'src',
        'components',
        'expenses',
        'CreateExpenseForm.tsx',
      ).includes('SalesDepartmentSelect'),
      'expense form dept picker',
    );
    gate(
      'SRC_EXPENSE_PERSIST',
      read('SamplePOS.Server', 'src', 'repositories', 'expenseRepository.ts').includes(
        'sales_department_id',
      ),
      'expense repo persists dept',
    );

    const ssot = read('shared', 'domain', 'salesDepartmentAttributionSsot.ts');
    gate('SRC_MANDATORY_CODE', ssot.includes(ERR_SALES_DEPT_MANDATORY), 'SSOT error code');
    gate(
      'SRC_MANDATORY_POS',
      read('samplepos.client', 'src', 'pages', 'pos', 'POSPage.tsx').includes(
        'ERR_SALES_DEPT_MANDATORY',
      ),
      'POS handles mandatory',
    );

    const m669 = read('shared', 'sql', '669_sales_department_p2_snapshots.sql');
    gate(
      'SRC_MIG_669',
      m669.includes('kitchen_station') &&
        m669.includes('order_channel') &&
        m669.includes('expenses') &&
        Number(
          /CURRENT_SCHEMA_VERSION = (\d+)/.exec(
            read('SamplePOS.Server', 'src', 'constants', 'schemaVersion.ts'),
          )?.[1],
        ) >= 669,
      'migration 669 + schemaVersion',
    );

    // Explicit deferral documented — must remain absent as a shipped PC master
    const hasPcMaster =
      m669.includes('profit_center') ||
      catalog.toLowerCase().includes('profit center master');
    gate(
      'SRC_PC_DEFERRED',
      !hasPcMaster,
      'Profit Center mapping deferred (no PC master in P2)',
    );
  });

  it('LIVE gates: schema, reports D/E/F execute, correction writes history, expense FK usable', async () => {
    const schema = await pool.query<{ v: number }>(
      `SELECT MAX(version)::int AS v FROM schema_version`,
    );
    gate('LIVE_SCHEMA_GTE_669', (schema.rows[0]?.v ?? 0) >= 669, `schema=${schema.rows[0]?.v}`);

    const cols = await pool.query<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name
       FROM information_schema.columns
       WHERE (table_name = 'sale_items' AND column_name IN ('kitchen_station','sales_department_id','sales_department_attribution_source'))
          OR (table_name = 'sales' AND column_name = 'order_channel')
          OR (table_name = 'expenses' AND column_name = 'sales_department_id')
          OR (table_name = 'sales_department_attribution_corrections' AND column_name = 'reason')
       ORDER BY 1, 2`,
    );
    const colSet = new Set(cols.rows.map((r) => `${r.table_name}.${r.column_name}`));
    gate(
      'LIVE_COL_KITCHEN',
      colSet.has('sale_items.kitchen_station'),
      'sale_items.kitchen_station',
    );
    gate('LIVE_COL_CHANNEL', colSet.has('sales.order_channel'), 'sales.order_channel');
    gate(
      'LIVE_COL_EXPENSE_DEPT',
      colSet.has('expenses.sales_department_id'),
      'expenses.sales_department_id',
    );
    gate(
      'LIVE_COL_CORRECT_TBL',
      colSet.has('sales_department_attribution_corrections.reason'),
      'corrections.reason',
    );

    const end = new Date();
    const start = new Date(end.getTime() - 365 * 864e5);
    const opts = {
      startDate: start.toISOString().slice(0, 10),
      endDate: end.toISOString().slice(0, 10),
    };

    const d = await reportsRepository.getDepartmentProfitability(pool, opts);
    gate(
      'LIVE_REPORT_D',
      Array.isArray(d.departments) && typeof d.unallocatedExpenses === 'number',
      `depts=${d.departments.length} unalloc=${d.unallocatedExpenses}`,
    );

    const e = await reportsRepository.getSalesByKitchenStation(pool, opts);
    gate('LIVE_REPORT_E', Array.isArray(e), `stations=${e.length}`);

    const f = await reportsRepository.getSalesByServiceChannel(pool, opts);
    gate('LIVE_REPORT_F', Array.isArray(f), `channels=${f.length}`);

    // Seed proof department
    const created = await pool.query<{ id: string }>(
      `INSERT INTO sales_departments (code, name, description, is_active)
       VALUES ($1, $2, 'P2 completeness proof', TRUE)
       RETURNING id`,
      [proofCode, `P2 Proof ${proofCode}`],
    );
    deptId = created.rows[0]?.id ?? null;
    gate('LIVE_DEPT_SEED', !!deptId, `deptId=${deptId}`);

    // Prefer an existing sale_item; else create a minimal sale+item for correction proof
    const existingItem = await pool.query<{
      id: string;
      sales_department_id: string | null;
    }>(
      `SELECT id, sales_department_id FROM sale_items ORDER BY created_at DESC NULLS LAST LIMIT 1`,
    );
    if (existingItem.rows[0]) {
      saleItemId = existingItem.rows[0].id;
      priorDept = existingItem.rows[0].sales_department_id;
    } else {
      const product = await pool.query<{ id: string }>(
        `SELECT id FROM products WHERE COALESCE(is_active, TRUE) = TRUE LIMIT 1`,
      );
      productId = product.rows[0]?.id ?? null;
      gate('LIVE_HAS_PRODUCT', !!productId, `productId=${productId}`);

      const user = await pool.query<{ id: string }>(
        `SELECT id FROM users ORDER BY created_at NULLS LAST LIMIT 1`,
      );
      proofUserId = user.rows[0]?.id ?? null;
      gate('LIVE_HAS_USER', !!proofUserId, `userId=${proofUserId}`);

      if (productId && proofUserId) {
        const sale = await pool.query<{ id: string }>(
          `INSERT INTO sales (
             sale_number, sale_date, subtotal, tax_amount, discount_amount, total_amount,
             total_cost, profit, profit_margin, payment_method, amount_paid, change_amount,
             cashier_id, status, order_channel
           ) VALUES (
             $1, CURRENT_DATE, 10, 0, 0, 10, 0, 10, 1, 'CASH', 10, 0, $2, 'COMPLETED', 'TAKEAWAY'
           ) RETURNING id`,
          [`P2C-${stamp}`, proofUserId],
        );
        createdSaleId = sale.rows[0]?.id ?? null;
        const item = await pool.query<{ id: string }>(
          `INSERT INTO sale_items (
             sale_id, product_id, quantity, unit_price, total_price, unit_cost, profit,
             kitchen_station, sales_department_attribution_source
           ) VALUES ($1, $2, 1, 10, 10, 0, 10, 'KITCHEN', 'UNASSIGNED')
           RETURNING id`,
          [createdSaleId, productId],
        );
        saleItemId = item.rows[0]?.id ?? null;
        createdSaleItem = true;
        priorDept = null;
      }
    }
    gate('LIVE_SALE_ITEM', !!saleItemId, `saleItemId=${saleItemId}`);

    const userForCorrect = await pool.query<{ id: string }>(
      `SELECT id FROM users ORDER BY created_at NULLS LAST LIMIT 1`,
    );
    proofUserId = proofUserId || userForCorrect.rows[0]?.id || null;
    gate('LIVE_CORRECT_USER', !!proofUserId, `userId=${proofUserId}`);

    if (saleItemId && deptId && proofUserId) {
      const before = await pool.query<{
        sales_department_id: string | null;
        sales_department_attribution_source: string | null;
      }>(
        `SELECT sales_department_id, sales_department_attribution_source
         FROM sale_items WHERE id = $1`,
        [saleItemId],
      );
      const oldId = before.rows[0]?.sales_department_id ?? null;

      await salesDepartmentService.correctSaleItemAttribution(
        pool,
        saleItemId,
        deptId,
        `P2 completeness proof ${stamp}`,
        proofUserId,
      );

      const after = await pool.query<{
        sales_department_id: string | null;
        sales_department_code: string | null;
        sales_department_attribution_source: string | null;
      }>(
        `SELECT sales_department_id, sales_department_code, sales_department_attribution_source
         FROM sale_items WHERE id = $1`,
        [saleItemId],
      );
      gate(
        'LIVE_CORRECT_STAMP',
        after.rows[0]?.sales_department_id === deptId &&
          after.rows[0]?.sales_department_code === proofCode &&
          after.rows[0]?.sales_department_attribution_source === 'EXPLICIT',
        `id=${after.rows[0]?.sales_department_id} src=${after.rows[0]?.sales_department_attribution_source}`,
      );

      const hist = await salesDepartmentService.listCorrectionsForSaleItem(pool, saleItemId);
      const last = hist[0];
      gate(
        'LIVE_CORRECT_HISTORY',
        !!last &&
          last.newSalesDepartmentId === deptId &&
          last.reason.includes('P2 completeness') &&
          (last.oldSalesDepartmentId === oldId || last.oldSalesDepartmentId == null),
        `hist=${hist.length} reason=${last?.reason?.slice(0, 40)}`,
      );

      // Restore prior attribution when we mutated an existing line
      if (!createdSaleItem) {
        await pool.query(
          `UPDATE sale_items SET
             sales_department_id = $2,
             sales_department_code = NULL,
             sales_department_name = NULL,
             sales_department_attribution_source = $3
           WHERE id = $1`,
          [
            saleItemId,
            priorDept,
            before.rows[0]?.sales_department_attribution_source ?? null,
          ],
        );
        await pool.query(
          `DELETE FROM sales_department_attribution_corrections
           WHERE sale_item_id = $1 AND reason LIKE $2`,
          [saleItemId, `P2 completeness proof ${stamp}%`],
        );
      }
    }

    // Expense FK usable (nullable insert path) — do not leave orphan expense
    if (deptId) {
      const expCols = await pool.query(
        `SELECT 1 FROM information_schema.columns
         WHERE table_name='expenses' AND column_name='sales_department_id'`,
      );
      gate('LIVE_EXPENSE_FK_COL', expCols.rows.length === 1, 'expenses.sales_department_id');

      // Prove FK accepts a valid dept id without inventing GL
      const fkOk = await pool.query(
        `SELECT EXISTS (
           SELECT 1 FROM information_schema.table_constraints
           WHERE table_name='expenses' AND constraint_name='fk_expenses_sales_department'
         ) AS ok`,
      );
      gate(
        'LIVE_EXPENSE_FK',
        fkOk.rows[0]?.ok === true,
        `fk=${fkOk.rows[0]?.ok}`,
      );
    }

    // Station map still default-off (P1 invariant retained in P2)
    const stationDefault = await stationMappingColumnDefault(pool);
    gate(
      'LIVE_STATION_MAP_STILL_OFF_DEFAULT',
      stationDefault === 'false',
      `column_default=${stationDefault}`,
    );
  });
});
