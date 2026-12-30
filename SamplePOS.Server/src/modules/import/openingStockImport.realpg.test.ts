/**
 * REAL Postgres: product import with opening stock, and manual stock increases on expiry-tracked products.
 *
 * Run: node --experimental-vm-modules ./node_modules/jest/bin/jest.js src/modules/import/openingStockImport.realpg.test.ts --no-coverage --testTimeout=120000 --forceExit
 */
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';
import { createScratchFromTemplate, type TemplateScratch } from '../../test/realPgTemplate.js';
import { connectionManager } from '../../db/connectionManager.js';
import { addCalendarDays } from '../../../../shared/inventory-lot/lotRules.js';
import { getBusinessDate } from '../../utils/dateRange.js';
import { captureInventoryCoupling } from '../../services/inventorySubledgerCoupling.js';
import { inventoryService } from '../inventory/inventoryService.js';
import { stockCountService } from '../inventory/stockCountService.js';
import { goodsReceiptService } from '../goods-receipts/goodsReceiptService.js';
import * as importRepo from './importRepository.js';
import { processImportJob } from './importWorker.js';

type Strategy = 'SKIP' | 'UPDATE' | 'FAIL';

const today = getBusinessDate();
const E1 = addCalendarDays(today, 200);
const E2 = addCalendarDays(today, 400);
const E3 = addCalendarDays(today, 600);
const PAST = addCalendarDays(today, -5);

const HEADER = 'SKU,Name,Unit of Measure,Cost Price,Selling Price,Quantity On Hand,Batch Number,Expiry Date,Track Expiry';
const csv = (...rows: string[]) => [HEADER, ...rows].join('\n');

describe.each([false, true])('opening stock import on real Postgres (multistore=%s)', (multistore) => {
  let db: TemplateScratch;
  let pool: Pool;
  let userId: string;
  let dir: string;
  let fileNo = 0;

  beforeAll(async () => {
    const scratch = await createScratchFromTemplate();
    if (!scratch) throw new Error('sp_template_local required');
    db = scratch;
    pool = db.pool;
    dir = mkdtempSync(path.join(tmpdir(), 'opening-import-'));
    jest.spyOn(connectionManager, 'getPool').mockImplementation(() => pool);

    // Older local template copies predate the goods receipt bonus column.
    const sqlDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../shared/sql');
    await pool.query(readFileSync(path.join(sqlDir, '671_gr_bonus_quantity.sql'), 'utf8'));
    await pool.query(readFileSync(path.join(sqlDir, '673_store_stock_import.sql'), 'utf8'));

    await pool.query(`INSERT INTO system_settings (is_multistore_enabled) VALUES ($1)`, [multistore]);
    if (multistore) {
      await pool.query(
        `INSERT INTO store_locations (code, name, store_type, is_default_receiving, is_pos_selling)
         VALUES ('MAIN', 'Main', 'MAIN', true, false), ('SELL', 'Selling', 'SELLING', false, true)`,
      );
    }
    const [y, m] = today.split('-').map(Number);
    await pool.query(
      `INSERT INTO accounting_periods (period_year, period_month, period_start, period_end, status)
       VALUES ($1, $2, date_trunc('month', $3::date)::date, (date_trunc('month', $3::date) + interval '1 month - 1 day')::date, 'OPEN')
       ON CONFLICT DO NOTHING`,
      [y, m, today],
    );
    userId = (await pool.query<{ id: string }>(`SELECT id FROM users LIMIT 1`)).rows[0].id;
  }, 120000);

  afterAll(async () => {
    jest.restoreAllMocks();
    if (dir) rmSync(dir, { recursive: true, force: true });
    await db?.drop();
  }, 120000);

  async function runImport(content: string, strategy: Strategy = 'SKIP') {
    const filePath = path.join(dir, `f${++fileNo}.csv`);
    writeFileSync(filePath, content);
    const job = await importRepo.createImportJob(
      {
        jobNumber: await importRepo.generateJobNumber(pool),
        entityType: 'PRODUCT',
        fileName: path.basename(filePath),
        filePath,
        fileSizeBytes: content.length,
        duplicateStrategy: strategy,
        userId,
      },
      pool,
    );
    await processImportJob({
      jobId: job.id,
      entityType: 'PRODUCT',
      duplicateStrategy: strategy,
      filePath,
      userId,
      tenantPoolConfig: { tenantId: 't', slug: 't', databaseName: db.name, databaseHost: 'localhost', databasePort: 5432 },
    });
    const done = (await importRepo.findJobById(job.id, pool))!;
    const errors = (await importRepo.getJobErrors(job.id, 2000, 0, pool)).rows;
    expect(done.rowsProcessed).toBe(done.rowsTotal);
    expect(done.rowsImported + done.rowsSkipped + done.rowsFailed).toBe(done.rowsTotal);
    expect(errors.length).toBe(done.rowsFailed);
    return { job: done, errors, fileKept: existsSync(filePath) };
  }

  async function productId(sku: string): Promise<string> {
    const r = await pool.query<{ id: string }>(`SELECT id FROM products WHERE sku = $1`, [sku]);
    return r.rows[0].id;
  }

  async function batches(sku: string) {
    const r = await pool.query(
      `SELECT b.id, b.batch_number, b.remaining_quantity::float8 AS qty, b.cost_price::float8 AS cost,
              b.expiry_date::text AS expiry
       FROM inventory_batches b JOIN products p ON p.id = b.product_id
       WHERE p.sku = $1 AND b.remaining_quantity > 0 ORDER BY b.expiry_date NULLS LAST, b.batch_number`,
      [sku],
    );
    return r.rows as Array<{ id: string; batch_number: string; qty: number; cost: number; expiry: string | null }>;
  }

  async function count(table: string): Promise<number> {
    return Number((await pool.query(`SELECT COUNT(*) AS n FROM ${table}`)).rows[0].n);
  }

  async function account(code: string): Promise<number> {
    const r = await pool.query(
      `SELECT COALESCE(SUM(le."DebitAmount" - le."CreditAmount"), 0)::float8 AS v
       FROM ledger_entries le
       JOIN ledger_transactions lt ON lt."Id" = le."TransactionId"
       JOIN accounts a ON a."Id" = le."AccountId"
       WHERE a."AccountCode" = $1 AND lt."Status" = 'POSTED'`,
      [code],
    );
    return r.rows[0].v;
  }

  async function assertIntegrity() {
    const client = await pool.connect();
    try {
      const c = await captureInventoryCoupling(client);
      expect(Math.abs(c.gap)).toBeLessThanOrEqual(0.02);
    } finally {
      client.release();
    }
    const drift = await pool.query(`
      SELECT p.sku, COALESCE(pi.quantity_on_hand, 0)::float8 AS qoh,
             COALESCE((SELECT SUM(remaining_quantity) FROM inventory_batches b WHERE b.product_id = p.id), 0)::float8 AS bq,
             COALESCE((SELECT SUM(remaining_quantity) FROM cost_layers c WHERE c.product_id = p.id AND c.is_active), 0)::float8 AS cq
      FROM products p LEFT JOIN product_inventory pi ON pi.product_id = p.id`);
    for (const r of drift.rows) {
      expect({ sku: r.sku, qoh: r.qoh, cq: r.cq }).toEqual({ sku: r.sku, qoh: r.bq, cq: r.bq });
    }
    const valueDrift = await pool.query(`
      SELECT p.sku,
        COALESCE((SELECT SUM(remaining_quantity * cost_price) FROM inventory_batches b WHERE b.product_id = p.id), 0)::float8 AS bv,
        COALESCE((SELECT SUM(remaining_quantity * unit_cost) FROM cost_layers c WHERE c.product_id = p.id AND c.is_active), 0)::float8 AS cv
      FROM products p`);
    for (const r of valueDrift.rows) expect(Math.abs(r.bv - r.cv)).toBeLessThan(0.05);
    if (multistore) {
      const store = await pool.query(`
        SELECT b.batch_number, b.remaining_quantity::float8 AS bq,
               COALESCE((SELECT SUM(ib.quantity_on_hand) FROM inventory_balances ib
                         JOIN product_lots pl ON pl.id = ib.product_lot_id WHERE pl.inventory_batch_id = b.id), 0)::float8 AS sq
        FROM inventory_batches b`);
      for (const r of store.rows) expect(r.sq).toBeCloseTo(r.bq, 4);
      const proj = await pool.query(`
        SELECT COUNT(*)::int AS n FROM product_lots pl JOIN inventory_batches b ON b.id = pl.inventory_batch_id
        WHERE pl.expiry_date IS DISTINCT FROM b.expiry_date`);
      expect(proj.rows[0].n).toBe(0);
    }
  }

  it('imports stock with expiry and posts matching GL, then re-imports without change', async () => {
    const file = csv(
      `A1,Alpha,Tablets,100,200,10,,${E1},TRUE`,
      `A2,Beta,Piece,666.666,1000,3,,${E2},TRUE`,
      `A3,Gamma,Piece,50,80,4,,,FALSE`,
    );
    const first = await runImport(file);
    expect(first.errors).toEqual([]);
    expect(first.job.status).toBe('COMPLETED');
    expect(first.job.rowsImported).toBe(3);
    expect(first.fileKept).toBe(false);

    expect(await batches('A1')).toMatchObject([{ batch_number: 'IMP-INIT-A1', qty: 10, cost: 100, expiry: E1 }]);
    expect(await batches('A2')).toMatchObject([{ qty: 3, cost: 666.67, expiry: E2 }]);
    expect(await account('1300')).toBeCloseTo(1000 + 2000.01 + 200, 2);
    expect(await account('3050')).toBeCloseTo(-(1000 + 2000.01 + 200), 2);
    await assertIntegrity();

    const grs = await count('goods_receipts');
    const moves = await count('stock_movements');
    const journals = await count('ledger_transactions');
    for (const strategy of ['UPDATE', 'SKIP', 'UPDATE'] as const) {
      const again = await runImport(file, strategy);
      expect(again.errors).toEqual([]);
      expect(again.job.status).toBe('COMPLETED');
      if (strategy === 'SKIP') expect(again.job.rowsSkipped).toBe(3);
    }
    expect(await count('goods_receipts')).toBe(grs);
    expect(await count('stock_movements')).toBe(moves);
    expect(await count('ledger_transactions')).toBe(journals);
    await assertIntegrity();
  });

  it('applies quantity changes on UPDATE in both directions', async () => {
    const before = await account('1300');
    expect((await runImport(csv(`A1,Alpha,Tablets,100,200,15,,${E1},TRUE`), 'UPDATE')).errors).toEqual([]);
    expect(await account('1300')).toBeCloseTo(before + 500, 2);
    await assertIntegrity();
    expect((await runImport(csv(`A1,Alpha,Tablets,100,200,6,,${E1},TRUE`), 'UPDATE')).errors).toEqual([]);
    expect(await account('1300')).toBeCloseTo(before - 400, 2);
    expect((await batches('A1'))[0].qty).toBe(6);
    await assertIntegrity();

    const costChange = await runImport(csv(`A1,Alpha,Tablets,120,200,6,,${E1},TRUE`), 'UPDATE');
    expect(costChange.job.status).toBe('FAILED');
    expect(costChange.fileKept).toBe(true);
    expect(costChange.errors[0].errorMessage).toMatch(/cost cannot be changed/);
    await assertIntegrity();
  });

  it('imports repeated SKUs as separate batches of one product', async () => {
    const file = csv(
      `M1,Multi,Tablet,10,20,5,,${E1},TRUE`,
      `M1,Multi,Tablet,12,20,7,,${E2},TRUE`,
      `M2,Numbered,Tablet,10,20,2,LOT-A,${E1},TRUE`,
      `M2,Numbered,Tablet,10,20,3,LOT-B,${E1},TRUE`,
    );
    const res = await runImport(file, 'FAIL');
    expect(res.errors).toEqual([]);
    expect(res.job.rowsImported).toBe(4);
    expect(await batches('M1')).toMatchObject([
      { qty: 5, cost: 10, expiry: E1 },
      { qty: 7, cost: 12, expiry: E2 },
    ]);
    expect((await batches('M2')).map((b) => b.batch_number)).toEqual(['LOT-A', 'LOT-B']);
    await assertIntegrity();

    expect((await runImport(file, 'UPDATE')).errors).toEqual([]);
    expect(await batches('M1')).toHaveLength(2);
    // A single-row follow-up for one of the batches updates that batch only.
    expect((await runImport(csv(`M1,Multi,Tablet,12,20,4,,${E2},TRUE`), 'UPDATE')).errors).toEqual([]);
    expect(await batches('M1')).toMatchObject([{ qty: 5, expiry: E1 }, { qty: 4, expiry: E2 }]);
    await assertIntegrity();
  });

  it('rejects true duplicates and conflicting product details row by row', async () => {
    const res = await runImport(csv(
      `D1,Dup,Tablet,10,20,5,,${E1},TRUE`,
      `D1,Dup,Tablet,10,20,9,,${E1},TRUE`,
      `D1,Other name,Tablet,10,20,9,,${E2},TRUE`,
      `D1,Dup,Tablet,10,20,9,X1,${E2},TRUE`,
    ));
    expect(res.job.rowsImported).toBe(1);
    expect(res.errors.map((e) => e.rowNumber).sort()).toEqual([2, 3, 4]);
    expect(await batches('D1')).toHaveLength(1);
    await assertIntegrity();
  });

  it('rejects expiry problems per row and keeps valid rows', async () => {
    const res = await runImport(csv(
      `X1,NoQty,Tablet,10,20,0,,${E1},TRUE`,
      `X2,Missing,Tablet,10,20,5,,,TRUE`,
      `X3,Expired,Tablet,10,20,5,,${PAST},TRUE`,
      `X4,Contradiction,Tablet,10,20,5,,${E1},FALSE`,
      `X5,Implied,Tablet,10,20,5,,${E1},`,
      `X6,MasterOnly,Tablet,10,20,0,,,TRUE`,
    ));
    expect(res.errors.map((e) => e.rowNumber).sort()).toEqual([1, 2, 3, 4]);
    expect(res.job.rowsImported).toBe(2);
    const left = await pool.query(`SELECT sku, track_expiry FROM products WHERE sku LIKE 'X%' ORDER BY sku`);
    expect(left.rows).toEqual([{ sku: 'X5', track_expiry: true }, { sku: 'X6', track_expiry: true }]);
    expect((await batches('X5'))[0].expiry).toBe(E1);

    // Blank Track Expiry on UPDATE keeps the product's setting.
    expect((await runImport(csv(`X6,MasterOnly,Tablet,10,20,0,,,`), 'UPDATE')).errors).toEqual([]);
    expect((await pool.query(`SELECT track_expiry FROM products WHERE sku='X6'`)).rows[0].track_expiry).toBe(true);

    // SKIP can still add opening stock to a product that was imported without stock.
    const stock = await runImport(csv(`X6,MasterOnly,Tablet,10,20,8,,${E2},TRUE`), 'SKIP');
    expect(stock.job.rowsImported).toBe(1);
    expect((await batches('X6'))[0]).toMatchObject({ qty: 8, expiry: E2 });
    await assertIntegrity();
  });

  it('handles batches of one SKU split across chunks', async () => {
    const rows = [`C0,Chunk,Tablet,1,2,1,,${E1},TRUE`];
    for (let i = 1; i < 505; i++) rows.push(`C${i},Chunk item ${i},Tablet,1,2,1,,${E1},TRUE`);
    rows.push(`C0,Chunk,Tablet,1,2,2,,${E2},TRUE`);
    const res = await runImport(csv(...rows), 'FAIL');
    expect(res.errors).toEqual([]);
    expect(res.job.rowsImported).toBe(506);
    expect(await batches('C0')).toMatchObject([{ qty: 1, expiry: E1 }, { qty: 2, expiry: E2 }]);
    await assertIntegrity();
  }, 240000);

  it('rolls back product creation when posting fails', async () => {
    const spy = jest.spyOn(goodsReceiptService, 'createOpeningBalanceGRN').mockRejectedValueOnce(new Error('boom'));
    const res = await runImport(csv(`R1,Rollback,Tablet,10,20,5,,${E1},TRUE`));
    spy.mockRestore();
    expect(res.job.status).toBe('FAILED');
    expect((await pool.query(`SELECT 1 FROM products WHERE sku='R1'`)).rowCount).toBe(0);
  });

  it('warns about look-alike names under different SKUs', async () => {
    const res = await runImport(csv(
      `L1,duloxetine 30mg uk,Tablet,10,20,5,,${E1},TRUE`,
      `L2,Duloxetine 30mgs UK,Tablets,10,20,5,,${E2},TRUE`,
    ));
    expect(res.job.status).toBe('COMPLETED');
    expect(res.job.errorSummary).toMatch(/L1, L2/);
  });

  it('reads US-style dates consistently across a file', async () => {
    const [y, m] = E1.split('-');
    const res = await runImport(csv(
      `U1,UsOne,Tablet,10,20,1,,${m}/05/${y},TRUE`,
      `U2,UsTwo,Tablet,10,20,1,,${m}/25/${y},TRUE`,
    ));
    expect(res.errors).toEqual([]);
    expect((await batches('U1'))[0].expiry).toBe(`${y}-${m}-05`);
    expect((await batches('U2'))[0].expiry).toBe(`${y}-${m}-25`);
    await assertIntegrity();
  });

  it('requires an expiry date for manual stock increases', async () => {
    await runImport(csv(`N1,Manual,Tablet,10,20,0,,,TRUE`, `N2,Plain,Tablet,10,20,0,,,FALSE`));
    const n1 = await productId('N1');
    const increase = (extra: { batchId?: string; expiryDate?: string; quantity?: number } = {}) =>
      inventoryService.adjustBatch(pool, {
        productId: n1,
        quantity: extra.quantity ?? 5,
        direction: 'IN',
        reason: 'PHYSICAL_COUNT',
        notes: 'count increase',
        userId,
        batchId: extra.batchId,
        expiryDate: extra.expiryDate,
      });

    const docs = await count('inventory_adjustment_documents');
    await expect(increase()).rejects.toMatchObject({ errorCode: 'ERR_INVENTORY_EXPIRY_REQUIRED' });
    await expect(increase({ expiryDate: PAST })).rejects.toThrow(/past/);
    await expect(inventoryService.adjustInventory(pool, n1, 2, 'manual increase', userId)).rejects.toMatchObject({
      errorCode: 'ERR_INVENTORY_EXPIRY_REQUIRED',
    });
    expect(await count('inventory_adjustment_documents')).toBe(docs);
    expect(await batches('N1')).toEqual([]);

    await increase({ expiryDate: E1 });
    const [b1] = await batches('N1');
    expect(b1).toMatchObject({ qty: 5, expiry: E1 });

    await increase(); // only one dated batch: reused
    await increase({ batchId: b1.id, expiryDate: E1 });
    expect(await batches('N1')).toMatchObject([{ id: b1.id, qty: 15 }]);

    await expect(increase({ batchId: b1.id, expiryDate: E2 })).rejects.toMatchObject({
      errorCode: 'ERR_INVENTORY_EXPIRY_REQUIRED',
    });
    await increase({ expiryDate: E2 });
    expect(await batches('N1')).toMatchObject([{ qty: 15, expiry: E1 }, { qty: 5, expiry: E2 }]);
    await expect(increase()).rejects.toMatchObject({ errorCode: 'ERR_INVENTORY_EXPIRY_REQUIRED' });
    await inventoryService.adjustInventory(pool, n1, 1, 'manual increase', userId, { expiryDate: E3 });
    expect(await batches('N1')).toHaveLength(3);

    // Legacy undated stock is left alone; new stock gets its own dated batch.
    await pool.query(`UPDATE inventory_batches SET expiry_date = NULL WHERE id = $1`, [b1.id]);
    await pool.query(`UPDATE product_lots SET expiry_date = NULL WHERE inventory_batch_id = $1`, [b1.id]);
    await expect(increase({ batchId: b1.id, expiryDate: E1 })).rejects.toThrow(/Batch Management/);
    await increase({ expiryDate: E1 });
    const after = await batches('N1');
    expect(after.find((b) => b.id === b1.id)).toMatchObject({ qty: 15, expiry: null });
    expect(after.find((b) => b.expiry === E1)).toMatchObject({ qty: 5 });

    const n2 = await productId('N2');
    await inventoryService.adjustBatch(pool, {
      productId: n2, quantity: 3, direction: 'IN', reason: 'ADJUSTMENT', notes: 'plain increase', userId,
    });
    expect(await batches('N2')).toMatchObject([{ qty: 3, expiry: null }]);
    await assertIntegrity();
  });

  it('keeps expiry on stock-count increases and refuses undated ones', async () => {
    const n1 = await productId('N1');
    const dated = (await batches('N1')).find((b) => b.expiry === E1);
    expect(dated).toBeTruthy();
    const lot = await pool.query<{ id: string }>(
      `SELECT id FROM product_lots WHERE inventory_batch_id = $1 LIMIT 1`,
      [dated!.id],
    );
    const store = multistore
      ? (await pool.query<{ id: string }>(
          `SELECT sl.id FROM store_locations sl
           JOIN inventory_balances ib ON ib.store_location_id = sl.id
           WHERE ib.product_lot_id = $1 AND ib.quantity_on_hand > 0
           LIMIT 1`,
          [lot.rows[0].id],
        )).rows[0].id
      : null;

    const countUp = async (qty: number) => {
      const created = await stockCountService.createStockCount(pool, {
        name: `count-${fileNo}-${qty}`,
        locationId: store,
        includeAllProducts: true,
        createdById: userId,
      });
      const countId = created.stockCount.id as string;
      await stockCountService.updateCountLine(pool, {
        stockCountId: countId,
        productId: n1,
        productLotId: lot.rows[0]?.id ?? null,
        batchId: dated!.id,
        countedQty: qty,
        uom: 'BASE',
        userId,
      });
      return stockCountService.validateStockCount(pool, {
        stockCountId: countId,
        validatedById: userId,
        notes: 'expiry count',
      });
    };

    const before = dated!.qty;
    await countUp(before + 2);
    expect((await batches('N1')).find((b) => b.id === dated!.id)).toMatchObject({ qty: before + 2, expiry: E1 });

    await pool.query(`UPDATE inventory_batches SET expiry_date = NULL WHERE id = $1`, [dated!.id]);
    await pool.query(`UPDATE product_lots SET expiry_date = NULL WHERE inventory_batch_id = $1`, [dated!.id]);
    await expect(countUp(before + 4)).rejects.toThrow(/Batch Management|expiry/i);
    expect((await batches('N1')).find((b) => b.id === dated!.id)).toMatchObject({ qty: before + 2, expiry: null });

    await pool.query(`UPDATE inventory_batches SET expiry_date = $2 WHERE id = $1`, [dated!.id, E1]);
    await pool.query(`UPDATE product_lots SET expiry_date = $2 WHERE inventory_batch_id = $1`, [dated!.id, E1]);
    await assertIntegrity();
  });

  it('refuses to overwrite stock that is already in use', async () => {
    const a1 = await productId('A1');
    await inventoryService.adjustBatch(pool, {
      productId: a1, quantity: 1, direction: 'OUT', reason: 'ADJUSTMENT', notes: 'used one unit', userId,
    });
    const same = await runImport(csv(`A1,Alpha,Tablets,100,200,6,,${E1},TRUE`), 'UPDATE');
    expect(same.errors).toEqual([]);
    expect((await batches('A1'))[0].qty).toBe(5);

    const changed = await runImport(csv(`A1,Alpha,Tablets,100,200,20,,${E1},TRUE`), 'UPDATE');
    expect(changed.errors[0].errorMessage).toMatch(/outside opening stock/);
    const operational = await runImport(csv(`N1,Manual,Tablet,10,20,20,,${E1},TRUE`), 'UPDATE');
    expect(operational.errors[0].errorMessage).toMatch(/outside opening stock/);
    const skipped = await runImport(csv(`N1,Manual,Tablet,10,20,20,,${E1},TRUE`), 'SKIP');
    expect(skipped.job.rowsSkipped).toBe(1);
    await assertIntegrity();
  });
});
