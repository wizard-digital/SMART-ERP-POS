/**
 * Commercial selling price lists — SQL only.
 * Retail prices stay on product_valuation / product_uoms.
 */

import type { Pool, PoolClient } from 'pg';
import { tableHasColumn } from '../../db/schemaColumnCache.js';

export type DbConn = Pool | PoolClient;

export interface SellingPriceListRow {
  id: string;
  code: string;
  name: string;
  description: string | null;
  is_retail: boolean;
  is_system: boolean;
  is_active: boolean;
  default_method?: string | null;
  adjustment_value?: string | null;
  rounding_policy?: string | null;
  missing_price_policy?: string | null;
  created_at: string;
  updated_at: string;
}

export interface SellingPriceListExclusionRow {
  id: string;
  price_list_id: string;
  product_id: string;
  product_name?: string | null;
  product_sku?: string | null;
  created_at: string;
}

export interface SellingPriceListItemRow {
  id: string;
  price_list_id: string;
  product_id: string;
  product_name?: string;
  product_sku?: string | null;
  uom_id: string | null;
  uom_name?: string | null;
  unit_price: string;
  created_at: string;
  updated_at: string;
}

export function normalisePriceList(row: SellingPriceListRow): {
  id: string;
  code: string;
  name: string;
  description: string | null;
  isRetail: boolean;
  isSystem: boolean;
  isActive: boolean;
  defaultMethod: 'NONE' | 'DISCOUNT_PERCENT';
  adjustmentValue: number | null;
  roundingPolicy: 'HALF_UP' | 'UP' | 'DOWN' | 'HALF_EVEN';
  missingPricePolicy: 'FALLBACK_RETAIL' | 'STRICT' | null;
  createdAt: string;
  updatedAt: string;
} {
  const roundingPolicy = row.rounding_policy === 'UP' || row.rounding_policy === 'DOWN' || row.rounding_policy === 'HALF_EVEN'
    ? row.rounding_policy
    : 'HALF_UP';
  const missingPricePolicy = row.missing_price_policy === 'STRICT' || row.missing_price_policy === 'FALLBACK_RETAIL'
    ? row.missing_price_policy
    : null;
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    description: row.description,
    isRetail: row.is_retail,
    isSystem: row.is_system,
    isActive: row.is_active,
    defaultMethod: row.default_method === 'DISCOUNT_PERCENT' ? 'DISCOUNT_PERCENT' : 'NONE',
    adjustmentValue: row.adjustment_value != null && Number.isFinite(Number(row.adjustment_value))
      ? Number(row.adjustment_value)
      : null,
    roundingPolicy,
    missingPricePolicy,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function normalisePriceListExclusion(row: SellingPriceListExclusionRow) {
  return {
    id: row.id,
    priceListId: row.price_list_id,
    productId: row.product_id,
    productName: row.product_name ?? null,
    productSku: row.product_sku ?? null,
    createdAt: row.created_at,
  };
}

export function normalisePriceListItem(row: SellingPriceListItemRow) {
  return {
    id: row.id,
    priceListId: row.price_list_id,
    productId: row.product_id,
    productName: row.product_name ?? null,
    productSku: row.product_sku ?? null,
    uomId: row.uom_id,
    uomName: row.uom_name ?? null,
    unitPrice: Number(row.unit_price),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function listsTableReady(conn: DbConn): Promise<boolean> {
  return tableHasColumn(conn, 'selling_price_lists', 'id');
}

async function listRuleColumnsReady(conn: DbConn): Promise<boolean> {
  return tableHasColumn(conn, 'selling_price_lists', 'default_method');
}

async function exclusionsTableReady(conn: DbConn): Promise<boolean> {
  return tableHasColumn(conn, 'selling_price_list_exclusions', 'id');
}

function listSelectSql(ruleReady: boolean): string {
  return ruleReady
    ? `id, code, name, description, is_retail, is_system, is_active,
       default_method, adjustment_value::text, rounding_policy, missing_price_policy,
       created_at::text, updated_at::text`
    : `id, code, name, description, is_retail, is_system, is_active,
       'NONE'::text AS default_method, NULL::text AS adjustment_value,
       'HALF_UP'::text AS rounding_policy, NULL::text AS missing_price_policy,
       created_at::text, updated_at::text`;
}

export async function listSellingPriceLists(
  conn: DbConn,
  isActive?: boolean,
): Promise<SellingPriceListRow[]> {
  if (!(await listsTableReady(conn))) return [];
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (isActive !== undefined) {
    params.push(isActive);
    conditions.push(`is_active = $${params.length}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const result = await conn.query<SellingPriceListRow>(
    `SELECT ${listSelectSql(await listRuleColumnsReady(conn))}
     FROM selling_price_lists
     ${where}
     ORDER BY is_retail DESC, name ASC`,
    params,
  );
  return result.rows;
}

export async function getSellingPriceListById(
  conn: DbConn,
  id: string,
): Promise<SellingPriceListRow | null> {
  if (!(await listsTableReady(conn))) return null;
  const result = await conn.query<SellingPriceListRow>(
    `SELECT ${listSelectSql(await listRuleColumnsReady(conn))}
     FROM selling_price_lists
     WHERE id = $1`,
    [id],
  );
  return result.rows[0] ?? null;
}

export async function getRetailPriceList(conn: DbConn): Promise<SellingPriceListRow | null> {
  if (!(await listsTableReady(conn))) return null;
  const result = await conn.query<SellingPriceListRow>(
    `SELECT ${listSelectSql(await listRuleColumnsReady(conn))}
     FROM selling_price_lists
     WHERE is_retail = TRUE
     LIMIT 1`,
  );
  return result.rows[0] ?? null;
}

export async function createSellingPriceList(
  conn: DbConn,
  data: { code: string; name: string; description?: string | null },
): Promise<SellingPriceListRow> {
  const result = await conn.query<SellingPriceListRow>(
    `INSERT INTO selling_price_lists (code, name, description, is_retail, is_system)
     VALUES ($1, $2, $3, FALSE, FALSE)
     RETURNING ${listSelectSql(await listRuleColumnsReady(conn))}`,
    [data.code, data.name, data.description ?? null],
  );
  return result.rows[0];
}

export async function updateSellingPriceList(
  conn: DbConn,
  id: string,
  data: {
    name?: string;
    description?: string | null;
    isActive?: boolean;
    defaultMethod?: 'NONE' | 'DISCOUNT_PERCENT';
    adjustmentValue?: number | null;
    roundingPolicy?: 'HALF_UP' | 'UP' | 'DOWN' | 'HALF_EVEN';
    missingPricePolicy?: 'FALLBACK_RETAIL' | 'STRICT' | null;
  },
): Promise<SellingPriceListRow | null> {
  const fields: string[] = [];
  const values: unknown[] = [];
  let i = 1;
  if (data.name !== undefined) {
    fields.push(`name = $${i++}`);
    values.push(data.name);
  }
  if (data.description !== undefined) {
    fields.push(`description = $${i++}`);
    values.push(data.description);
  }
  if (data.isActive !== undefined) {
    fields.push(`is_active = $${i++}`);
    values.push(data.isActive);
  }
  const ruleReady = await listRuleColumnsReady(conn);
  if (ruleReady && data.defaultMethod !== undefined) {
    fields.push(`default_method = $${i++}`);
    values.push(data.defaultMethod);
  }
  if (ruleReady && data.adjustmentValue !== undefined) {
    fields.push(`adjustment_value = $${i++}`);
    values.push(data.adjustmentValue);
  }
  if (ruleReady && data.roundingPolicy !== undefined) {
    fields.push(`rounding_policy = $${i++}`);
    values.push(data.roundingPolicy);
  }
  if (ruleReady && data.missingPricePolicy !== undefined) {
    fields.push(`missing_price_policy = $${i++}`);
    values.push(data.missingPricePolicy);
  }
  if (fields.length === 0) return getSellingPriceListById(conn, id);
  fields.push('updated_at = NOW()');
  values.push(id);
  const result = await conn.query<SellingPriceListRow>(
    `UPDATE selling_price_lists
     SET ${fields.join(', ')}
     WHERE id = $${i}
     RETURNING ${listSelectSql(ruleReady)}`,
    values,
  );
  return result.rows[0] ?? null;
}

export async function listSellingPriceListItems(
  conn: DbConn,
  priceListId: string,
  options?: { search?: string; limit?: number; offset?: number },
): Promise<{ rows: SellingPriceListItemRow[]; total: number }> {
  if (!(await listsTableReady(conn))) return { rows: [], total: 0 };
  const params: unknown[] = [priceListId];
  let searchSql = '';
  if (options?.search) {
    params.push(`%${options.search}%`);
    searchSql = `AND (p.name ILIKE $${params.length} OR COALESCE(p.sku, '') ILIKE $${params.length})`;
  }
  const count = await conn.query<{ total: string }>(
    `SELECT COUNT(*)::text AS total
     FROM selling_price_list_items i
     JOIN products p ON p.id = i.product_id
     WHERE i.price_list_id = $1 ${searchSql}`,
    params,
  );
  const limit = options?.limit ?? 100;
  const offset = options?.offset ?? 0;
  params.push(limit, offset);
  const result = await conn.query<SellingPriceListItemRow>(
    `SELECT i.id, i.price_list_id, i.product_id, p.name AS product_name, p.sku AS product_sku,
            i.uom_id, u.name AS uom_name, i.unit_price::text, i.created_at::text, i.updated_at::text
     FROM selling_price_list_items i
     JOIN products p ON p.id = i.product_id
     LEFT JOIN uoms u ON u.id = i.uom_id
     WHERE i.price_list_id = $1 ${searchSql}
     ORDER BY p.name ASC, u.name ASC NULLS FIRST
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  return { rows: result.rows, total: Number(count.rows[0]?.total ?? 0) };
}

export async function upsertSellingPriceListItem(
  conn: DbConn,
  data: { priceListId: string; productId: string; uomId: string | null; unitPrice: number },
): Promise<SellingPriceListItemRow> {
  if (data.uomId) {
    const existing = await conn.query<{ id: string }>(
      `SELECT id FROM selling_price_list_items
       WHERE price_list_id = $1 AND product_id = $2 AND uom_id = $3`,
      [data.priceListId, data.productId, data.uomId],
    );
    if (existing.rows[0]) {
      const updated = await conn.query<SellingPriceListItemRow>(
        `UPDATE selling_price_list_items
         SET unit_price = $2, updated_at = NOW()
         WHERE id = $1
         RETURNING id, price_list_id, product_id, uom_id, unit_price::text,
                   created_at::text, updated_at::text`,
        [existing.rows[0].id, data.unitPrice],
      );
      return updated.rows[0];
    }
    const inserted = await conn.query<SellingPriceListItemRow>(
      `INSERT INTO selling_price_list_items (price_list_id, product_id, uom_id, unit_price)
       VALUES ($1, $2, $3, $4)
       RETURNING id, price_list_id, product_id, uom_id, unit_price::text,
                 created_at::text, updated_at::text`,
      [data.priceListId, data.productId, data.uomId, data.unitPrice],
    );
    return inserted.rows[0];
  }

  const existing = await conn.query<{ id: string }>(
    `SELECT id FROM selling_price_list_items
     WHERE price_list_id = $1 AND product_id = $2 AND uom_id IS NULL`,
    [data.priceListId, data.productId],
  );
  if (existing.rows[0]) {
    const updated = await conn.query<SellingPriceListItemRow>(
      `UPDATE selling_price_list_items
       SET unit_price = $2, updated_at = NOW()
       WHERE id = $1
       RETURNING id, price_list_id, product_id, uom_id, unit_price::text,
                 created_at::text, updated_at::text`,
      [existing.rows[0].id, data.unitPrice],
    );
    return updated.rows[0];
  }
  const inserted = await conn.query<SellingPriceListItemRow>(
    `INSERT INTO selling_price_list_items (price_list_id, product_id, uom_id, unit_price)
     VALUES ($1, $2, NULL, $3)
     RETURNING id, price_list_id, product_id, uom_id, unit_price::text,
               created_at::text, updated_at::text`,
    [data.priceListId, data.productId, data.unitPrice],
  );
  return inserted.rows[0];
}

export async function deleteSellingPriceListItem(conn: DbConn, id: string): Promise<boolean> {
  const result = await conn.query(`DELETE FROM selling_price_list_items WHERE id = $1`, [id]);
  return (result.rowCount ?? 0) > 0;
}

export async function getCustomerDefaultPriceListId(
  conn: DbConn,
  customerId: string,
): Promise<string | null> {
  const hasCol = await tableHasColumn(conn, 'customers', 'default_price_list_id');
  if (!hasCol) return null;
  const result = await conn.query<{ default_price_list_id: string | null }>(
    `SELECT default_price_list_id FROM customers WHERE id = $1`,
    [customerId],
  );
  return result.rows[0]?.default_price_list_id ?? null;
}

export interface ResolvedListItemPrices {
  basePrice: number | null;
  uomPrices: Map<string, number>;
}

export async function getListItemPricesForProducts(
  conn: DbConn,
  priceListId: string,
  productIds: string[],
): Promise<Map<string, ResolvedListItemPrices>> {
  const map = new Map<string, ResolvedListItemPrices>();
  if (productIds.length === 0 || !(await listsTableReady(conn))) return map;
  const result = await conn.query<{
    product_id: string;
    uom_id: string | null;
    unit_price: string;
  }>(
    `SELECT product_id, uom_id, unit_price::text
     FROM selling_price_list_items
     WHERE price_list_id = $1 AND product_id = ANY($2)`,
    [priceListId, productIds],
  );
  for (const row of result.rows) {
    const current = map.get(row.product_id) ?? { basePrice: null, uomPrices: new Map() };
    const price = Number(row.unit_price);
    if (!Number.isFinite(price) || price < 0) continue;
    if (row.uom_id) current.uomPrices.set(row.uom_id, price);
    else current.basePrice = price;
    map.set(row.product_id, current);
  }
  return map;
}

export async function productUomBelongsToProduct(
  conn: DbConn,
  productId: string,
  uomId: string,
): Promise<boolean> {
  const result = await conn.query(
    `SELECT 1 FROM product_uoms WHERE product_id = $1 AND uom_id = $2 LIMIT 1`,
    [productId, uomId],
  );
  return result.rows.length > 0;
}

export async function isProductExcludedFromPriceList(
  conn: DbConn,
  priceListId: string,
  productId: string,
): Promise<boolean> {
  if (!(await exclusionsTableReady(conn))) return false;
  const result = await conn.query(
    `SELECT 1 FROM selling_price_list_exclusions
     WHERE price_list_id = $1 AND product_id = $2
     LIMIT 1`,
    [priceListId, productId],
  );
  return result.rows.length > 0;
}

export async function listPriceListExclusions(
  conn: DbConn,
  priceListId: string,
): Promise<SellingPriceListExclusionRow[]> {
  if (!(await exclusionsTableReady(conn))) return [];
  const result = await conn.query<SellingPriceListExclusionRow>(
    `SELECT e.id, e.price_list_id, e.product_id, p.name AS product_name, p.sku AS product_sku,
            e.created_at::text
     FROM selling_price_list_exclusions e
     JOIN products p ON p.id = e.product_id
     WHERE e.price_list_id = $1
     ORDER BY p.name ASC`,
    [priceListId],
  );
  return result.rows;
}

export async function upsertPriceListExclusion(
  conn: DbConn,
  priceListId: string,
  productId: string,
): Promise<SellingPriceListExclusionRow> {
  const result = await conn.query<SellingPriceListExclusionRow>(
    `INSERT INTO selling_price_list_exclusions (price_list_id, product_id)
     VALUES ($1, $2)
     ON CONFLICT (price_list_id, product_id) DO UPDATE SET product_id = EXCLUDED.product_id
     RETURNING id, price_list_id, product_id, created_at::text`,
    [priceListId, productId],
  );
  return result.rows[0];
}

export async function deletePriceListExclusion(
  conn: DbConn,
  exclusionId: string,
): Promise<boolean> {
  if (!(await exclusionsTableReady(conn))) return false;
  const result = await conn.query(
    `DELETE FROM selling_price_list_exclusions WHERE id = $1`,
    [exclusionId],
  );
  return (result.rowCount ?? 0) > 0;
}
