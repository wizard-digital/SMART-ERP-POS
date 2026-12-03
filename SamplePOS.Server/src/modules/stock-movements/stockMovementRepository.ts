// Stock Movement Repository - Raw SQL queries only
// No business logic, pure data access

import { Pool, PoolClient } from 'pg';
import {
  StockMovement,
  StockMovementWithDetails,
  RecordMovementData,
  MovementFilters,
} from './types.js';
import { getBusinessDate } from '../../utils/dateRange.js';
import { pickSortColumn, sqlSortOrder } from '../../utils/enterpriseListQuery.js';
import { allocateNextMovementNumber } from '../../utils/documentNumberAllocation.js';

const MOVEMENT_SORT_COLUMNS: Record<string, string> = {
  dateTime: 'sm.created_at',
  product: 'p.name',
  category: 'p.category',
  type: 'sm.movement_type',
  quantity: 'ABS(sm.quantity)',
  unitCost: 'sm.unit_cost',
  totalValue: '(ABS(sm.quantity) * COALESCE(sm.unit_cost, 0))',
  balanceAfter: 'bc.balance_after',
  reference: "COALESCE(s.sale_number, gr.receipt_number, st.transfer_number, sm.reference_id::text, '')",
  notes: 'sm.notes',
};

/**
 * Record stock movement
 * Accepts Pool or PoolClient to participate in caller's transaction.
 * Movement numbers use Postgres SEQUENCE (nextval) — no advisory lock across TX.
 */
export async function recordMovement(pool: Pool | PoolClient, data: RecordMovementData): Promise<StockMovement> {
  const movementNumber = await allocateNextMovementNumber(pool);

  const result = await pool.query(
    `INSERT INTO stock_movements (
      movement_number, product_id, batch_id, movement_type, quantity, unit_cost,
      reference_type, reference_id, notes, created_by_id,
      economic_event, posts_gl
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
    RETURNING 
      id,
      movement_number as "movementNumber",
      product_id as "productId",
      batch_id as "batchId",
      movement_type as "movementType",
      quantity,
      unit_cost as "unitCost",
      reference_type as "referenceType",
      reference_id as "referenceId",
      notes,
      created_by_id as "createdById",
      created_at as "createdAt",
      economic_event as "economicEvent",
      posts_gl as "postsGl"`,
    [
      movementNumber,
      data.productId,
      data.batchId || null,
      data.movementType,
      data.quantity,
      data.unitCost || null,
      data.referenceType || null,
      data.referenceId || null,
      data.notes || null,
      data.createdBy || null,
      data.economicEvent ?? null,
      data.postsGl ?? null,
    ]
  );
  return result.rows[0];
}

/**
 * Get movement history for a product
 */
export async function getMovementsByProduct(
  pool: Pool,
  productId: string,
  page: number = 1,
  limit: number = 100
): Promise<{ movements: StockMovementWithDetails[]; total: number }> {
  const offset = (page - 1) * limit;

  const countResult = await pool.query('SELECT COUNT(*) FROM stock_movements WHERE product_id = $1', [
    productId,
  ]);

  const result = await pool.query(
    `WITH balance_cte AS (
       SELECT
         sm.id,
         SUM(
           CASE WHEN sm.movement_type IN (
             'GOODS_RECEIPT','ADJUSTMENT_IN','TRANSFER_IN','RETURN','OPENING_BALANCE','SUPPLIER_RETURN'
           ) THEN sm.quantity ELSE -sm.quantity END
         ) OVER (
           PARTITION BY sm.product_id
           ORDER BY sm.created_at ASC, sm.id ASC
         ) AS balance_after
       FROM stock_movements sm
       WHERE sm.product_id = $1
     )
     SELECT
       sm.id,
       sm.movement_number AS "movementNumber",
       sm.product_id AS "productId",
       sm.batch_id AS "batchId",
       sm.movement_type AS "movementType",
       sm.quantity,
       sm.unit_cost AS "unitCost",
       sm.reference_type AS "referenceType",
       sm.reference_id AS "referenceId",
       sm.notes,
       sm.created_by_id AS "createdById",
       sm.created_at AS "createdAt",
       p.name AS "productName",
       p.category AS "productCategory",
       COALESCE(def_u.symbol, 'PCS') AS "productUom",
       b.batch_number AS "batchNumber",
       s.sale_number AS "saleNumber",
       gr.receipt_number AS "grNumber",
       st.transfer_number AS "transferNumber",
       sup."CompanyName" AS "supplierName",
       u.full_name AS "userName",
       bc.balance_after AS "balanceAfter"
     FROM stock_movements sm
     JOIN products p ON sm.product_id = p.id
     LEFT JOIN inventory_batches b ON sm.batch_id = b.id
     LEFT JOIN sales s ON sm.reference_type = 'SALE' AND sm.reference_id = s.id
     LEFT JOIN goods_receipts gr ON sm.reference_type = 'GOODS_RECEIPT' AND sm.reference_id = gr.id
     LEFT JOIN store_transfers st ON sm.reference_type = 'STORE_TRANSFER' AND sm.reference_id = st.id
     LEFT JOIN purchase_orders po ON gr.purchase_order_id = po.id
     LEFT JOIN suppliers sup ON po.supplier_id = sup."Id"
     LEFT JOIN product_uoms def_uom ON def_uom.product_id = p.id AND def_uom.is_default = true
     LEFT JOIN uoms def_u ON def_uom.uom_id = def_u.id
     LEFT JOIN users u ON sm.created_by_id = u.id
     JOIN balance_cte bc ON bc.id = sm.id
     WHERE sm.product_id = $1
     ORDER BY sm.created_at DESC, sm.id DESC
     LIMIT $2 OFFSET $3`,
    [productId, limit, offset]
  );

  return {
    movements: result.rows,
    total: parseInt(countResult.rows[0].count),
  };
}

/**
 * Get movement history for a batch
 */
export async function getMovementsByBatch(
  pool: Pool,
  batchId: string,
  page: number = 1,
  limit: number = 100
): Promise<{ movements: StockMovementWithDetails[]; total: number }> {
  const offset = (page - 1) * limit;

  const countResult = await pool.query('SELECT COUNT(*) FROM stock_movements WHERE batch_id = $1', [
    batchId,
  ]);

  const result = await pool.query(
    `WITH balance_cte AS (
       SELECT
         sm.id,
         SUM(
           CASE WHEN sm.movement_type IN (
             'GOODS_RECEIPT','ADJUSTMENT_IN','TRANSFER_IN','RETURN','OPENING_BALANCE','SUPPLIER_RETURN'
           ) THEN sm.quantity ELSE -sm.quantity END
         ) OVER (
           PARTITION BY sm.product_id
           ORDER BY sm.created_at ASC, sm.id ASC
         ) AS balance_after
       FROM stock_movements sm
       WHERE sm.batch_id = $1
     )
     SELECT
       sm.id,
       sm.movement_number AS "movementNumber",
       sm.product_id AS "productId",
       sm.batch_id AS "batchId",
       sm.movement_type AS "movementType",
       sm.quantity,
       sm.unit_cost AS "unitCost",
       sm.reference_type AS "referenceType",
       sm.reference_id AS "referenceId",
       sm.notes,
       sm.created_by_id AS "createdById",
       sm.created_at AS "createdAt",
       p.name AS "productName",
       p.category AS "productCategory",
       COALESCE(def_u.symbol, 'PCS') AS "productUom",
       b.batch_number AS "batchNumber",
       s.sale_number AS "saleNumber",
       gr.receipt_number AS "grNumber",
       st.transfer_number AS "transferNumber",
       sup."CompanyName" AS "supplierName",
       u.full_name AS "userName",
       bc.balance_after AS "balanceAfter"
     FROM stock_movements sm
     JOIN products p ON sm.product_id = p.id
     LEFT JOIN inventory_batches b ON sm.batch_id = b.id
     LEFT JOIN sales s ON sm.reference_type = 'SALE' AND sm.reference_id = s.id
     LEFT JOIN goods_receipts gr ON sm.reference_type = 'GOODS_RECEIPT' AND sm.reference_id = gr.id
     LEFT JOIN store_transfers st ON sm.reference_type = 'STORE_TRANSFER' AND sm.reference_id = st.id
     LEFT JOIN purchase_orders po ON gr.purchase_order_id = po.id
     LEFT JOIN suppliers sup ON po.supplier_id = sup."Id"
     LEFT JOIN product_uoms def_uom ON def_uom.product_id = p.id AND def_uom.is_default = true
     LEFT JOIN uoms def_u ON def_uom.uom_id = def_u.id
     LEFT JOIN users u ON sm.created_by_id = u.id
     JOIN balance_cte bc ON bc.id = sm.id
     WHERE sm.batch_id = $1
     ORDER BY sm.created_at DESC, sm.id DESC
     LIMIT $2 OFFSET $3`,
    [batchId, limit, offset]
  );

  return {
    movements: result.rows,
    total: parseInt(countResult.rows[0].count),
  };
}

/**
 * Get all movements with filters
 */
export async function getAllMovements(
  pool: Pool,
  page: number = 1,
  limit: number = 100,
  filters?: MovementFilters
): Promise<{ movements: StockMovementWithDetails[]; total: number }> {
  const offset = (page - 1) * limit;
  const whereClauses: string[] = [];
  const values: unknown[] = [];
  let paramIndex = 1;

  if (filters?.movementType) {
    const types = Array.isArray(filters.movementType) ? filters.movementType : [filters.movementType];
    // PG enum vs text[] — cast column so ANY($n::text[]) resolves.
    whereClauses.push(`sm.movement_type::text = ANY($${paramIndex++}::text[])`);
    values.push(types);
  }

  if (filters?.startDate) {
    whereClauses.push(`DATE(sm.created_at) >= DATE($${paramIndex++})`);
    values.push(filters.startDate);
  }

  if (filters?.endDate) {
    whereClauses.push(`DATE(sm.created_at) <= DATE($${paramIndex++})`);
    values.push(filters.endDate);
  }

  if (filters?.search) {
    const like = `%${filters.search}%`;
    whereClauses.push(
      `(p.name ILIKE $${paramIndex}
       OR COALESCE(p.sku::text, '') ILIKE $${paramIndex}
       OR COALESCE(b.batch_number, '') ILIKE $${paramIndex}
       OR COALESCE(s.sale_number, '') ILIKE $${paramIndex}
       OR COALESCE(gr.receipt_number, '') ILIKE $${paramIndex}
       OR COALESCE(st.transfer_number, '') ILIKE $${paramIndex}
       OR COALESCE(sm.notes, '') ILIKE $${paramIndex}
       OR COALESCE(sm.reference_id::text, '') ILIKE $${paramIndex})`
    );
    values.push(like);
    paramIndex++;
  }

  const whereClause = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

  const orderCol = pickSortColumn(filters?.sortBy, MOVEMENT_SORT_COLUMNS, 'dateTime');
  const orderDir = sqlSortOrder(filters?.sortOrder ?? (filters?.sortBy ? 'asc' : 'desc'));
  const orderBy = `${orderCol} ${orderDir}, sm.id ${orderDir}`;

  // Count query (includes same JOINs so search filter works)
  const countResult = await pool.query(
    `SELECT COUNT(*)
     FROM stock_movements sm
     JOIN products p ON sm.product_id = p.id
     LEFT JOIN inventory_batches b ON sm.batch_id = b.id
     LEFT JOIN sales s ON sm.reference_type = 'SALE' AND sm.reference_id = s.id
     LEFT JOIN goods_receipts gr ON sm.reference_type = 'GOODS_RECEIPT' AND sm.reference_id = gr.id
     LEFT JOIN store_transfers st ON sm.reference_type = 'STORE_TRANSFER' AND sm.reference_id = st.id
     ${whereClause}`,
    values
  );

  // Data query: CTE computes running balance per product over ALL movements,
  // then the outer query applies date/type/search filters and paginates.
  const result = await pool.query(
    `WITH balance_cte AS (
       SELECT
         sm.id,
         SUM(
           CASE WHEN sm.movement_type IN (
             'GOODS_RECEIPT','ADJUSTMENT_IN','TRANSFER_IN','RETURN','OPENING_BALANCE','SUPPLIER_RETURN'
           ) THEN sm.quantity ELSE -sm.quantity END
         ) OVER (
           PARTITION BY sm.product_id
           ORDER BY sm.created_at ASC, sm.id ASC
         ) AS balance_after
       FROM stock_movements sm
     )
     SELECT
       sm.id,
       sm.movement_number AS "movementNumber",
       sm.product_id AS "productId",
       sm.batch_id AS "batchId",
       sm.movement_type AS "movementType",
       sm.quantity,
       sm.unit_cost AS "unitCost",
       sm.reference_type AS "referenceType",
       sm.reference_id AS "referenceId",
       sm.notes,
       sm.created_by_id AS "createdById",
       sm.created_at AS "createdAt",
       p.name AS "productName",
       p.category AS "productCategory",
       COALESCE(def_u.symbol, 'PCS') AS "productUom",
       b.batch_number AS "batchNumber",
       s.sale_number AS "saleNumber",
       gr.receipt_number AS "grNumber",
       st.transfer_number AS "transferNumber",
       sup."CompanyName" AS "supplierName",
       bc.balance_after AS "balanceAfter"
     FROM stock_movements sm
     JOIN products p ON sm.product_id = p.id
     LEFT JOIN inventory_batches b ON sm.batch_id = b.id
     LEFT JOIN sales s ON sm.reference_type = 'SALE' AND sm.reference_id = s.id
     LEFT JOIN goods_receipts gr ON sm.reference_type = 'GOODS_RECEIPT' AND sm.reference_id = gr.id
     LEFT JOIN store_transfers st ON sm.reference_type = 'STORE_TRANSFER' AND sm.reference_id = st.id
     LEFT JOIN purchase_orders po ON gr.purchase_order_id = po.id
     LEFT JOIN suppliers sup ON po.supplier_id = sup."Id"
     LEFT JOIN product_uoms def_uom ON def_uom.product_id = p.id AND def_uom.is_default = true
     LEFT JOIN uoms def_u ON def_uom.uom_id = def_u.id
     JOIN balance_cte bc ON bc.id = sm.id
     ${whereClause}
     ORDER BY ${orderBy}
     LIMIT $${paramIndex} OFFSET $${paramIndex + 1}`,
    [...values, limit, offset]
  );

  return {
    movements: result.rows,
    total: parseInt(countResult.rows[0].count),
  };
}
