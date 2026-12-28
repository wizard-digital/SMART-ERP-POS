// Product History Repository - SQL only
// Quantity SSOT: quantity_change is always BASE units (NUMERIC 4dp).
// UoM labels on history cards are the product BASE UoM so running balances
// stay commensurate across GR / SALE / GOODS_ISSUE / transfers.

import { pool as globalPool } from '../../db/pool.js';
import type pg from 'pg';
import { toUtcRange, BUSINESS_TIMEZONE } from '../../utils/dateRange.js';
import { grBillableQuantitySql } from '../goods-receipts/grBillableSql.js';

export interface HistoryFilters {
  startDate?: string;
  endDate?: string;
  type?: string; // optional filter by type
  /** When set, restrict stock_movements to these types (history profile mask). */
  allowedMovementTypes?: string[];
}

/** Inventory base qty scale — matches NUMERIC(15,4) / INVENTORY_BASE_QTY_DP. */
const BASE_QTY_DP = 4;

export const productHistoryRepository = {
  async getGoodsReceiptEvents(productId: string, filters?: HistoryFilters, dbPool?: pg.Pool) {
    const pool = dbPool || globalPool;
    // Only COMPLETED goods receipts affect inventory & cost layers; DRAFT/CANCELLED have no stock impact.
    const where: string[] = ['gri.product_id = $1', `gr.status = 'COMPLETED'`];
    const params: unknown[] = [productId];
    let i = 2;

    if (filters?.startDate) {
      const { startUtc } = toUtcRange(filters.startDate, filters.startDate, BUSINESS_TIMEZONE);
      where.push(`gri.created_at >= $${i++}`);
      params.push(startUtc);
    }
    if (filters?.endDate) {
      const { endUtc } = toUtcRange(filters.endDate, filters.endDate, BUSINESS_TIMEZONE);
      where.push(`gri.created_at < $${i++}`);
      params.push(endUtc);
    }

    const sql = `
      WITH poi AS (
        SELECT purchase_order_id, product_id,
               SUM(
                 COALESCE(
                   base_qty,
                   ordered_quantity * COALESCE(NULLIF(conversion_factor, 0), 1)
                 )
               ) AS ordered_qty_base,
               AVG(unit_price) AS po_unit_price
        FROM purchase_order_items
        GROUP BY purchase_order_id, product_id
      )
      SELECT 
        gri.created_at AS event_date,
        'GOODS_RECEIPT' AS type,
        -- BASE qty only (never entry UoM). Prefer snapshot base_qty; else convert.
        ROUND(
          COALESCE(
            gri.base_qty,
            gri.received_quantity * COALESCE(
              NULLIF(gri.conversion_factor, 0),
              NULLIF(pu.conversion_factor, 0),
              1
            )
          )::numeric,
          ${BASE_QTY_DP}
        ) AS quantity_change,
        ROUND(gri.cost_price::numeric, 2) AS unit_cost,
        ROUND(
          (
            COALESCE(
              gri.base_qty,
              gri.received_quantity * COALESCE(
                NULLIF(gri.conversion_factor, 0),
                NULLIF(pu.conversion_factor, 0),
                1
              )
            ) * gri.cost_price
            * COALESCE(${grBillableQuantitySql('gri')} / NULLIF(gri.received_quantity, 0), 0)
          )::numeric,
          2
        ) AS total_cost,
        COALESCE(gri.batch_number, ib.batch_number) AS batch_number,
        COALESCE(gri.expiry_date, ib.expiry_date) AS expiry_date,
        gr.id AS gr_id,
        gr.receipt_number AS gr_number,
        gr.status AS gr_status,
        gr.received_date AS received_date,
        gr.notes AS supplier_delivery_note,
        po.id AS po_id,
        po.order_number AS po_number,
        s."Id" AS supplier_id,
        s."CompanyName" AS supplier_name,
        COALESCE(u.full_name, u.email) AS received_by_name,
        ROUND(poi.ordered_qty_base::numeric, ${BASE_QTY_DP}) AS ordered_quantity,
        ROUND(poi.po_unit_price::numeric, 2) AS po_unit_price,
        ROUND(
          (
            COALESCE(
              gri.base_qty,
              gri.received_quantity * COALESCE(
                NULLIF(gri.conversion_factor, 0),
                NULLIF(pu.conversion_factor, 0),
                1
              )
            )
            - COALESCE(
              poi.ordered_qty_base,
              COALESCE(
                gri.base_qty,
                gri.received_quantity * COALESCE(
                  NULLIF(gri.conversion_factor, 0),
                  NULLIF(pu.conversion_factor, 0),
                  1
                )
              )
            )
          )::numeric,
          ${BASE_QTY_DP}
        ) AS qty_variance,
        ROUND((gri.cost_price - COALESCE(poi.po_unit_price, gri.cost_price))::numeric, 2) AS cost_variance,
        -- Label with BASE UoM so running balance stays unit-consistent.
        COALESCE(gri.base_uom_id, p.base_uom_id) AS uom_id,
        COALESCE(base_uom.name, base_uom.symbol) AS uom_name,
        COALESCE(base_uom.symbol, base_uom.name) AS uom_symbol,
        ROUND(gri.received_quantity::numeric, ${BASE_QTY_DP}) AS entered_qty,
        entry_uom.name AS entered_uom_name,
        entry_uom.symbol AS entered_uom_symbol,
        ib.status AS batch_status,
        ROUND(ib.remaining_quantity::numeric, ${BASE_QTY_DP}) AS batch_remaining_qty
      FROM goods_receipt_items gri
      JOIN goods_receipts gr ON gr.id = gri.goods_receipt_id
      JOIN products p ON p.id = gri.product_id
      LEFT JOIN purchase_orders po ON po.id = gr.purchase_order_id
      LEFT JOIN suppliers s ON s."Id" = po.supplier_id
      LEFT JOIN users u ON u.id = gr.received_by_id
      LEFT JOIN poi ON poi.purchase_order_id = gr.purchase_order_id AND poi.product_id = gri.product_id
      LEFT JOIN product_uoms pu ON pu.product_id = gri.product_id AND pu.uom_id = gri.uom_id
      LEFT JOIN uoms entry_uom ON entry_uom.id = gri.uom_id
      LEFT JOIN uoms base_uom ON base_uom.id = COALESCE(gri.base_uom_id, p.base_uom_id)
      LEFT JOIN LATERAL (
        SELECT b.batch_number, b.expiry_date, b.status,
               (SELECT SUM(s.remaining_quantity) FROM inventory_batches s WHERE s.goods_receipt_item_id = gri.id) AS remaining_quantity
          FROM inventory_batches b
         WHERE b.goods_receipt_item_id = gri.id
         ORDER BY COALESCE(b.is_bonus, false), b.batch_number
         LIMIT 1
      ) ib ON true
      WHERE ${where.join(' AND ')}
      ORDER BY gri.created_at DESC`;

    const result = await pool.query(sql, params);
    return result.rows;
  },

  async getSaleEvents(productId: string, filters?: HistoryFilters, dbPool?: pg.Pool) {
    const pool = dbPool || globalPool;
    const where: string[] = ['si.product_id = $1'];
    const params: unknown[] = [productId];
    let i = 2;

    if (filters?.startDate) {
      const { startUtc } = toUtcRange(filters.startDate, filters.startDate, BUSINESS_TIMEZONE);
      where.push(`si.created_at >= $${i++}`);
      params.push(startUtc);
    }
    if (filters?.endDate) {
      const { endUtc } = toUtcRange(filters.endDate, filters.endDate, BUSINESS_TIMEZONE);
      where.push(`si.created_at < $${i++}`);
      params.push(endUtc);
    }

    const sql = `
      SELECT 
        si.created_at AS event_date,
        'SALE' AS type,
        -- One history card per sale_item. Qty is BASE (SSOT) —
        -- never selling UoM alone (would understate BOX lines).
        ROUND(
          -COALESCE(
            si.base_qty,
            si.quantity * COALESCE(NULLIF(si.conversion_factor, 0), 1)
          )::numeric,
          ${BASE_QTY_DP}
        ) AS quantity_change,
        ROUND(si.unit_price::numeric, 2) AS unit_price,
        ROUND(si.total_price::numeric, 2) AS line_total,
        ROUND(si.unit_cost::numeric, 2) AS cost_price,
        ROUND(si.profit::numeric, 2) AS profit,
        si.id AS sale_item_id,
        s.id AS sale_id,
        s.sale_number,
        s.status AS sale_status,
        s.customer_id,
        c.name AS customer_name,
        s.cashier_id AS sold_by,
        u.full_name AS sold_by_name,
        s.payment_method,
        ROUND(s.amount_paid::numeric, 2) AS payment_received,
        ROUND(s.change_amount::numeric, 2) AS change_amount,
        ROUND(s.total_amount::numeric, 2) AS total_amount,
        COALESCE(si.base_uom_id, p.base_uom_id) AS uom_id,
        COALESCE(base_uom.name, sold_uom.name) AS uom_name,
        COALESCE(base_uom.symbol, sold_uom.symbol) AS uom_symbol,
        ib.batch_number,
        ib.expiry_date,
        ib.status AS batch_status,
        ROUND(ib.remaining_quantity::numeric, ${BASE_QTY_DP}) AS batch_remaining_qty
      FROM sale_items si
      JOIN sales s ON s.id = si.sale_id
      JOIN products p ON p.id = si.product_id
      LEFT JOIN customers c ON c.id = s.customer_id
      LEFT JOIN users u ON u.id = s.cashier_id
      LEFT JOIN uoms sold_uom ON sold_uom.id = si.uom_id
      LEFT JOIN uoms base_uom ON base_uom.id = COALESCE(si.base_uom_id, p.base_uom_id)
      LEFT JOIN inventory_batches ib ON ib.id = si.batch_id
      WHERE ${where.join(' AND ')}
      ORDER BY si.created_at DESC`;

    const result = await pool.query(sql, params);
    return result.rows;
  },

  async getStockMovementEvents(productId: string, filters?: HistoryFilters, dbPool?: pg.Pool) {
    const pool = dbPool || globalPool;
    const where: string[] = [
      'sm.product_id = $1',
      // Exclude system-generated GR and SALE movements to avoid duplicates.
      // Include GOODS_ISSUE (+ reversal) and SUPPLIER_RETURN for distribution history.
      "sm.movement_type IN ('ADJUSTMENT_IN','ADJUSTMENT_OUT','TRANSFER_IN','TRANSFER_OUT','RETURN','DAMAGE','EXPIRY','OPENING_BALANCE','GOODS_ISSUE','GOODS_ISSUE_REVERSAL','SUPPLIER_RETURN')",
    ];
    const params: unknown[] = [productId];
    let i = 2;

    if (filters?.startDate) {
      const { startUtc } = toUtcRange(filters.startDate, filters.startDate, BUSINESS_TIMEZONE);
      where.push(`sm.created_at >= $${i++}`);
      params.push(startUtc);
    }
    if (filters?.endDate) {
      const { endUtc } = toUtcRange(filters.endDate, filters.endDate, BUSINESS_TIMEZONE);
      where.push(`sm.created_at < $${i++}`);
      params.push(endUtc);
    }
    // movement_type is a PG enum — parameterized text/text[] needs ::text on the column
    // (literal IN lists coerce; $1::text does not → "operator does not exist: movement_type = text").
    if (filters?.type) {
      where.push(`sm.movement_type::text = $${i++}`);
      params.push(filters.type);
    }
    if (filters?.allowedMovementTypes && filters.allowedMovementTypes.length > 0) {
      where.push(`sm.movement_type::text = ANY($${i++}::text[])`);
      params.push(filters.allowedMovementTypes);
    }

    const sql = `
      SELECT 
        sm.created_at AS event_date,
        sm.movement_type AS type,
        ROUND(
          (
            CASE 
              WHEN sm.movement_type IN ('ADJUSTMENT_IN','TRANSFER_IN','RETURN','OPENING_BALANCE','GOODS_ISSUE_REVERSAL') THEN sm.quantity
              ELSE -sm.quantity
            END
          )::numeric,
          ${BASE_QTY_DP}
        ) AS quantity_change,
        ROUND(sm.unit_cost::numeric, 2) AS unit_cost,
        b.batch_number,
        b.expiry_date,
        sm.id AS movement_id,
        sm.reference_type,
        sm.reference_id,
        sm.notes,
        -- Always label with BASE UoM (sm.quantity is base).
        COALESCE(sm.base_uom_id, p.base_uom_id) AS uom_id,
        COALESCE(base_uom.name, base_uom.symbol, entry_uom.name) AS uom_name,
        COALESCE(base_uom.symbol, base_uom.name, entry_uom.symbol) AS uom_symbol,
        ROUND(sm.entered_qty::numeric, ${BASE_QTY_DP}) AS entered_qty,
        entry_uom.name AS entered_uom_name,
        entry_uom.symbol AS entered_uom_symbol,
        COALESCE(u.full_name, u.email) AS actor_name
      FROM stock_movements sm
      JOIN products p ON p.id = sm.product_id
      LEFT JOIN inventory_batches b ON b.id = sm.batch_id
      LEFT JOIN uoms entry_uom ON entry_uom.id = sm.uom_id
      LEFT JOIN uoms base_uom ON base_uom.id = COALESCE(sm.base_uom_id, p.base_uom_id)
      LEFT JOIN users u ON u.id = sm.created_by_id
      WHERE ${where.join(' AND ')}
      ORDER BY sm.created_at DESC`;

    const result = await pool.query(sql, params);
    return result.rows;
  },
};
