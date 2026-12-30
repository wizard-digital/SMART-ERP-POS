/**
 * REAL Postgres: store stock import adds quantity on one store and leaves other stores unchanged.
 *
 * Run: node --experimental-vm-modules ./node_modules/jest/bin/jest.js src/modules/import/storeStockImport.realpg.test.ts --no-coverage --testTimeout=120000 --forceExit
 */
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
import * as importRepo from './importRepository.js';
import { processImportJob } from './importWorker.js';

const today = getBusinessDate();
const E1 = addCalendarDays(today, 200);
const E2 = addCalendarDays(today, 400);
const HEADER = 'SKU,Name,Unit of Measure,Cost Price,Selling Price,Quantity On Hand,Batch Number,Expiry Date,Track Expiry';
const csv = (...rows: string[]) => [HEADER, ...rows].join('\n');

describe('store stock import on real Postgres', () => {
  let db: TemplateScratch;
  let pool: Pool;
  let userId: string;
  let dir: string;
  let fileNo = 0;
  let mainId: string;
  let sellId: string;

  beforeAll(async () => {
    const scratch = await createScratchFromTemplate();
    if (!scratch) throw new Error('sp_template_local required');
    db = scratch;
    pool = db.pool;
    dir = mkdtempSync(path.join(tmpdir(), 'store-stock-'));
    jest.spyOn(connectionManager, 'getPool').mockImplementation(() => pool);

    const sqlDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../shared/sql');
    await pool.query(readFileSync(path.join(sqlDir, '671_gr_bonus_quantity.sql'), 'utf8'));
    await pool.query(readFileSync(path.join(sqlDir, '673_store_stock_import.sql'), 'utf8'));
    await pool.query(`INSERT INTO system_settings (is_multistore_enabled) VALUES (true)`);
    await pool.query(
      `INSERT INTO store_locations (code, name, store_type, is_default_receiving, is_pos_selling)
       VALUES ('MAIN', 'Main', 'MAIN', true, false), ('SELL', 'Selling', 'SELLING', false, true)`,
    );
    mainId = (await pool.query<{ id: string }>(`SELECT id FROM store_locations WHERE code = 'MAIN'`)).rows[0].id;
    sellId = (await pool.query<{ id: string }>(`SELECT id FROM store_locations WHERE code = 'SELL'`)).rows[0].id;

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

  async function runImport(
    content: string,
    storeId: string | null,
    entityType: 'STORE_STOCK' | 'PRODUCT' = 'STORE_STOCK',
    duplicateStrategy: 'SKIP' | 'UPDATE' = entityType === 'PRODUCT' ? 'SKIP' : 'UPDATE',
  ) {
    const filePath = path.join(dir, `f${++fileNo}.csv`);
    writeFileSync(filePath, content);
    const job = await importRepo.createImportJob(
      {
        jobNumber: await importRepo.generateJobNumber(pool),
        entityType,
        fileName: path.basename(filePath),
        filePath,
        fileSizeBytes: content.length,
        duplicateStrategy,
        userId,
        targetStoreLocationId: entityType === 'STORE_STOCK' ? storeId : null,
      },
      pool,
    );
    await processImportJob({
      jobId: job.id,
      entityType,
      duplicateStrategy,
      filePath,
      userId,
      targetStoreLocationId: entityType === 'STORE_STOCK' ? storeId : null,
      tenantPoolConfig: { tenantId: 't', slug: 't', databaseName: db.name, databaseHost: 'localhost', databasePort: 5432 },
    });
    const done = (await importRepo.findJobById(job.id, pool))!;
    const errors = (await importRepo.getJobErrors(job.id, 2000, 0, pool)).rows;
    return { job: done, errors };
  }

  async function storeQty(sku: string, storeId: string): Promise<number> {
    const r = await pool.query<{ qty: string }>(
      `SELECT COALESCE(SUM(ib.quantity_on_hand), 0)::text AS qty
       FROM products p
       JOIN product_lots pl ON pl.product_id = p.id
       JOIN inventory_balances ib ON ib.product_lot_id = pl.id
       WHERE p.sku = $1 AND ib.store_location_id = $2`,
      [sku, storeId],
    );
    return Number(r.rows[0].qty);
  }

  async function batches(sku: string) {
    const r = await pool.query(
      `SELECT b.batch_number, b.remaining_quantity::float8 AS qty, b.expiry_date::text AS expiry
       FROM inventory_batches b JOIN products p ON p.id = b.product_id
       WHERE p.sku = $1 AND b.remaining_quantity > 0
       ORDER BY b.expiry_date, b.batch_number`,
      [sku],
    );
    return r.rows as Array<{ batch_number: string; qty: number; expiry: string | null }>;
  }

  async function assertIntegrity() {
    const client = await pool.connect();
    try {
      const coupling = await captureInventoryCoupling(client);
      expect(Math.abs(coupling.gap)).toBeLessThanOrEqual(0.02);
    } finally {
      client.release();
    }
    const drift = await pool.query(`
      SELECT b.batch_number, b.remaining_quantity::float8 AS bq,
             COALESCE((SELECT SUM(ib.quantity_on_hand) FROM inventory_balances ib
                       JOIN product_lots pl ON pl.id = ib.product_lot_id
                       WHERE pl.inventory_batch_id = b.id), 0)::float8 AS sq
      FROM inventory_batches b`);
    for (const row of drift.rows) expect(row.sq).toBeCloseTo(row.bq, 4);
  }

  it('adds selling-floor batches without changing main warehouse quantity, and re-import stays stable', async () => {
    const warehouse = await runImport(csv(`W1,Warehouse item,Tablet,10,20,40,MAIN-1,${E1},TRUE`), mainId);
    expect(warehouse.errors).toEqual([]);
    expect(await storeQty('W1', mainId)).toBe(40);
    expect(await storeQty('W1', sellId)).toBe(0);

    const shop = csv(
      `W1,Shop name must not rename,Tablet,10,20,12,,${E2},TRUE`,
      `N1,New shop item,Tablet,8,15,5,,${E1},TRUE`,
      `N1,New shop item,Tablet,8,15,3,,${E2},TRUE`,
    );
    const first = await runImport(shop, sellId);
    expect(first.errors).toEqual([]);
    expect(first.job.rowsImported).toBe(3);

    expect(await storeQty('W1', mainId)).toBe(40);
    expect(await storeQty('W1', sellId)).toBe(12);
    expect(await batches('W1')).toEqual([
      { batch_number: 'MAIN-1', qty: 40, expiry: E1 },
      { batch_number: `SHOP-W1-${E2.replace(/-/g, '')}`, qty: 12, expiry: E2 },
    ]);
    expect((await pool.query(`SELECT name FROM products WHERE sku = 'W1'`)).rows[0].name).toBe('Warehouse item');
    expect(await storeQty('N1', sellId)).toBe(8);
    expect(await storeQty('N1', mainId)).toBe(0);
    expect(await batches('N1')).toHaveLength(2);
    await assertIntegrity();

    const again = await runImport(shop, sellId);
    expect(again.errors).toEqual([]);
    expect(again.job.rowsSkipped).toBe(3);
    expect(await storeQty('W1', mainId)).toBe(40);
    expect(await storeQty('W1', sellId)).toBe(12);
    expect(await storeQty('N1', sellId)).toBe(8);
    expect(await batches('W1')).toHaveLength(2);
    await assertIntegrity();
  });

  it('adds shop quantity onto the same batch and keeps the warehouse balance', async () => {
    const warehouse = await runImport(csv(`W2,Shared batch,Tablet,10,20,40,LOT-SHARED,${E1},TRUE`), mainId);
    expect(warehouse.errors).toEqual([]);

    const shop = await runImport(csv(`W2,Shared batch,Tablet,10,20,6,LOT-SHARED,${E1},TRUE`), sellId);
    expect(shop.errors).toEqual([]);
    expect(await storeQty('W2', mainId)).toBe(40);
    expect(await storeQty('W2', sellId)).toBe(6);
    expect(await batches('W2')).toEqual([{ batch_number: 'LOT-SHARED', qty: 46, expiry: E1 }]);
    await assertIntegrity();

    const again = await runImport(csv(`W2,Shared batch,Tablet,10,20,6,LOT-SHARED,${E1},TRUE`), sellId);
    expect(again.errors).toEqual([]);
    expect(await storeQty('W2', mainId)).toBe(40);
    expect(await storeQty('W2', sellId)).toBe(6);
    expect(await batches('W2')).toEqual([{ batch_number: 'LOT-SHARED', qty: 46, expiry: E1 }]);
    await assertIntegrity();
  });

  it('adds shop stock beside warehouse adjustment history and keeps the main quantity', async () => {
    const created = await runImport(
      csv(`W3,Adjusted warehouse,Tablet,10,20,0,,,TRUE`),
      null,
      'PRODUCT',
    );
    expect(created.errors).toEqual([]);
    const productId = (await pool.query<{ id: string }>(`SELECT id FROM products WHERE sku = 'W3'`)).rows[0].id;
    await inventoryService.adjustBatch(pool, {
      productId,
      quantity: 40,
      direction: 'IN',
      reason: 'ADJUSTMENT',
      notes: 'warehouse stock take',
      userId,
      unitCost: 10,
      storeLocationId: mainId,
      expiryDate: E1,
    });
    expect(await storeQty('W3', mainId)).toBe(40);
    expect(await storeQty('W3', sellId)).toBe(0);

    const opening = await runImport(
      csv(`W3,Adjusted warehouse,Tablet,10,20,12,,${E2},TRUE`),
      sellId,
      'PRODUCT',
      'UPDATE',
    );
    expect(opening.job.rowsFailed).toBeGreaterThan(0);
    expect(opening.errors[0]?.errorMessage).toMatch(/already has stock recorded outside opening stock/);
    expect(await storeQty('W3', mainId)).toBe(40);
    expect(await storeQty('W3', sellId)).toBe(0);

    const shop = csv(
      `W3,Shop name must not rename,Tablet,10,20,12,,${E2},TRUE`,
      `W3,Shop name must not rename,Tablet,10,20,5,,${E1},TRUE`,
    );
    const first = await runImport(shop, sellId);
    expect(first.errors).toEqual([]);
    expect(await storeQty('W3', mainId)).toBe(40);
    expect(await storeQty('W3', sellId)).toBe(17);
    expect((await pool.query(`SELECT name FROM products WHERE sku = 'W3'`)).rows[0].name).toBe('Adjusted warehouse');
    expect(await batches('W3')).toEqual(expect.arrayContaining([
      expect.objectContaining({ qty: 40, expiry: E1 }),
      expect.objectContaining({ batch_number: `SHOP-W3-${E2.replace(/-/g, '')}`, qty: 12, expiry: E2 }),
      expect.objectContaining({ batch_number: `SHOP-W3-${E1.replace(/-/g, '')}`, qty: 5, expiry: E1 }),
    ]));
    await assertIntegrity();

    const again = await runImport(shop, sellId);
    expect(again.errors).toEqual([]);
    expect(again.job.rowsSkipped).toBe(2);
    expect(await storeQty('W3', mainId)).toBe(40);
    expect(await storeQty('W3', sellId)).toBe(17);
    await assertIntegrity();
  });
});
