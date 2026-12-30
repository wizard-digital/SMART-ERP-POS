/**
 * Store stock import.
 *
 * Posts unrecorded store quantity as DR Inventory / CR Opening Balance Equity
 * through AccountingCore, and places that quantity on the chosen store only.
 */

import type { Pool, PoolClient } from 'pg';
import { Money } from '../../utils/money.js';
import { UnitOfWork } from '../../db/unitOfWork.js';
import { goodsReceiptRepository } from '../goods-receipts/goodsReceiptRepository.js';
import * as costLayerService from '../../services/costLayerService.js';
import * as glEntryService from '../../services/glEntryService.js';
import { batchFetchProducts } from '../../db/batchFetch.js';
import { InventoryBusinessRules } from '../../middleware/businessRules.js';
import { getBusinessDate } from '../../utils/dateRange.js';
import { allocateNextMovementNumber } from '../../utils/documentNumberAllocation.js';
import { syncProductQuantity } from '../../utils/inventorySync.js';
import {
  assertInventoryCouplingUnchanged,
  captureInventoryCoupling,
  documentTotalDiffersFromSubledger,
  resolveGl1300FromBatchSubledgerDelta,
} from '../../services/inventorySubledgerCoupling.js';
import { ValidationError } from '../../middleware/errorHandler.js';
import { receiveStoreStockLot } from '../inventory-lot/lotService.js';
import { isMultistoreEnabled } from '../inventory/warehouse/multistoreSettings.js';
import { storeLocationRepository } from '../inventory/warehouse/storeLocationRepository.js';
import { normalizeLotDate } from '../../../../shared/inventory-lot/lotRules.js';
import {
  planStoreStockItem,
  storeStockBatchNumber,
  type ExistingStoreBatch,
  type StoreStockItem,
} from './storeStockPlan.js';
import logger from '../../utils/logger.js';

export async function resolveStoreStockTarget(
  client: Pool | PoolClient,
  targetStoreLocationId: string | null | undefined,
): Promise<string | null> {
  if (!(await isMultistoreEnabled(client))) return null;
  if (targetStoreLocationId) {
    const store = await storeLocationRepository.getById(client, targetStoreLocationId);
    if (!store?.isActive) throw new ValidationError('Selected store is not active');
    if (store.storeType === 'TRANSIT') {
      throw new ValidationError('Store stock cannot be imported into the in-transit store');
    }
    return store.id;
  }
  const selling = await storeLocationRepository.getActivePosSellingStore(client);
  if (!selling) {
    throw new ValidationError('Choose the store that should receive this stock');
  }
  return selling.id;
}

export async function previewStoreStockItem(
  client: PoolClient,
  item: StoreStockItem,
  storeLocationId: string | null,
) {
  const batchNumber = storeStockBatchNumber(item.sku, item.expiryDate, item.batchNumber);
  const existing = await loadExistingStoreBatch(client, item.productId, batchNumber, storeLocationId);
  return planStoreStockItem(item, existing);
}

async function loadExistingStoreBatch(
  client: PoolClient,
  productId: string,
  batchNumber: string,
  storeLocationId: string | null,
): Promise<ExistingStoreBatch | undefined> {
  const batch = await client.query<{
    id: string;
    batch_number: string;
    remaining_quantity: string;
    cost_price: string;
    expiry_date: string | null;
    status: string;
  }>(
    `SELECT id, batch_number, remaining_quantity, cost_price, expiry_date::text AS expiry_date,
            COALESCE(status::text, 'ACTIVE') AS status
     FROM inventory_batches
     WHERE product_id = $1 AND batch_number = $2`,
    [productId, batchNumber],
  );
  const row = batch.rows[0];
  if (!row) return undefined;

  let storeQuantity = Number(row.remaining_quantity);
  if (storeLocationId) {
    const balance = await client.query<{ qty: string }>(
      `SELECT COALESCE(ib.quantity_on_hand, 0)::text AS qty
       FROM product_lots pl
       LEFT JOIN inventory_balances ib
         ON ib.product_lot_id = pl.id AND ib.store_location_id = $2
       WHERE pl.inventory_batch_id = $1
       ORDER BY pl.created_at ASC
       LIMIT 1`,
      [row.id, storeLocationId],
    );
    storeQuantity = Number(balance.rows[0]?.qty ?? 0);
  }

  return {
    id: row.id,
    batchNumber: row.batch_number,
    remainingQuantity: Number(row.remaining_quantity),
    storeQuantity,
    costPrice: Number(row.cost_price),
    expiryDate: normalizeLotDate(row.expiry_date),
    status: row.status,
  };
}

export async function createStoreStockImport(
  pool: Pool,
  items: StoreStockItem[],
  userId: string,
  targetStoreLocationId: string | null,
  txClient?: PoolClient,
): Promise<{ postedBatches: Set<string>; warnings: string[] }> {
  const postedBatches = new Set<string>();
  const warnings: string[] = [];
  if (items.length === 0) return { postedBatches, warnings };

  const post = async (client: PoolClient) => {
    await client.query("SET LOCAL app.skip_stock_movement_trigger = 'true'");
    const businessDate = getBusinessDate();
    const storeId = await resolveStoreStockTarget(client, targetStoreLocationId);
    const productIds = [...new Set(items.map((item) => item.productId))];
    const products = await batchFetchProducts(client, productIds);

    const planned: Array<{ item: StoreStockItem; batchNumber: string; existingId?: string; quantityDelta: number }> = [];
    const seen = new Set<string>();
    for (const item of items) {
      const batchNumber = storeStockBatchNumber(item.sku, item.expiryDate, item.batchNumber);
      const key = `${item.productId}|${batchNumber}`;
      if (seen.has(key)) throw new ValidationError(`Batch ${batchNumber} for ${item.sku} is listed more than once`);
      seen.add(key);
      const existing = await loadExistingStoreBatch(client, item.productId, batchNumber, storeId);
      const decision = planStoreStockItem(item, existing);
      if (decision.kind === 'reject') throw new ValidationError(decision.reason);
      if (decision.kind === 'skip') {
        postedBatches.add(key);
        continue;
      }
      planned.push({
        item,
        batchNumber,
        existingId: decision.kind === 'add' ? decision.existing.id : undefined,
        quantityDelta: decision.kind === 'add' ? decision.quantityDelta : item.quantity,
      });
    }

    if (planned.length === 0) return;

    const gr = await goodsReceiptRepository.createGR(client, {
      purchaseOrderId: null,
      receiptDate: businessDate,
      notes: 'Store stock import',
      receivedBy: userId,
      source: 'OPENING_BALANCE',
    });
    await goodsReceiptRepository.finalizeGR(client, gr.id);

    const couplingBefore = await captureInventoryCoupling(client);
    const uomRes = await client.query<{ product_id: string; uom_id: string }>(
      `SELECT product_id, uom_id FROM product_uoms WHERE product_id = ANY($1::uuid[]) AND is_default = true`,
      [productIds],
    );
    const baseUomByProduct = new Map(uomRes.rows.map((row) => [row.product_id, row.uom_id]));
    const touched = new Set<string>();
    let movementValue = 0;

    for (const plan of planned) {
      const trackExpiry = !!products.get(plan.item.productId)?.track_expiry;
      InventoryBusinessRules.validateGRItemCompleteness({
        productId: plan.item.productId,
        receivedQuantity: plan.quantityDelta,
        unitCost: plan.item.costPrice,
        batchNumber: plan.batchNumber,
        expiryDate: plan.item.expiryDate ?? null,
        trackExpiry,
      });

      const lot = await receiveStoreStockLot(client, {
        productId: plan.item.productId,
        lotNumber: plan.batchNumber,
        quantity: plan.quantityDelta,
        costPrice: plan.item.costPrice,
        attributes: {
          receivedDate: businessDate,
          expiryDate: plan.item.expiryDate ?? null,
        },
        sourceType: 'OPENING_BALANCE',
        goodsReceiptId: gr.id,
        userId,
        targetStoreLocationId: storeId,
        existingLotId: plan.existingId ?? null,
      });

      touched.add(plan.item.productId);
      postedBatches.add(`${plan.item.productId}|${plan.batchNumber}`);
      const value = Money.toNumber(Money.lineTotal(plan.quantityDelta, lot.costPrice));
      movementValue += value;

      const movementNumber = await allocateNextMovementNumber(client);
      await client.query(
        `INSERT INTO stock_movements (
           movement_number, product_id, batch_id, movement_type, quantity, unit_cost,
           reference_type, reference_id, notes, created_by_id,
           entered_qty, base_uom_id, conversion_factor
         ) VALUES ($1, $2, $3, 'OPENING_BALANCE'::movement_type, $4, $5,
                   'GOODS_RECEIPT', $6, $7, $8, $9, $10, $11)`,
        [
          movementNumber,
          plan.item.productId,
          lot.id,
          plan.quantityDelta,
          lot.costPrice,
          gr.id,
          `Store stock import qty ${plan.quantityDelta}`,
          userId,
          plan.quantityDelta,
          baseUomByProduct.get(plan.item.productId) ?? null,
          1,
        ],
      );

      await costLayerService.createCostLayer(
        {
          productId: plan.item.productId,
          quantity: plan.quantityDelta,
          unitCost: lot.costPrice,
          goodsReceiptId: gr.id,
          batchNumber: plan.batchNumber,
        },
        undefined,
        client,
      );
    }

    for (const productId of touched) {
      await syncProductQuantity(client, productId);
    }

    const couplingAfter = await captureInventoryCoupling(client);
    const increase = resolveGl1300FromBatchSubledgerDelta(couplingBefore, couplingAfter, 'receipt');
    if (documentTotalDiffersFromSubledger(movementValue, increase)) {
      logger.warn('[STORE STOCK] JS movement totals differ from batch subledger — posting GL from SQL delta', {
        grId: gr.id,
        movementValue,
        batchSubledgerIncrease: increase,
      });
    }
    if (increase !== 0) {
      await glEntryService.recordOpeningStockImportSummaryToGL(
        {
          grId: gr.id,
          grNumber: gr.grNumber || gr.id,
          importDate: businessDate,
          totalValue: increase,
          documentLabel: 'Store stock import',
        },
        pool,
        client,
      );
    }

    assertInventoryCouplingUnchanged(
      couplingBefore,
      await captureInventoryCoupling(client),
      `store stock import ${gr.grNumber || gr.id}`,
    );
  };

  if (txClient) await post(txClient);
  else await UnitOfWork.run(pool, post);

  return { postedBatches, warnings };
}
