import type { Pool } from 'pg';
import type { DocCatalogueCandidate } from '../../../../shared/domain/documentIntelligenceMatchingSsot.js';

type Db = Pick<Pool, 'query'>;

const COLS = `
    p.id AS product_id,
    p.sku,
    p.barcode,
    p.name,
    COALESCE(p.is_active, TRUE) AS is_active,
    COALESCE(p.track_expiry, FALSE) AS track_expiry,
    COALESCE(bu.symbol, bu.name) AS base_uom_name,
    COALESCE(pu.symbol, pu.name) AS purchase_uom_name
`;

const FROM_PRODUCTS = `
  FROM products p
  LEFT JOIN uoms bu ON bu.id = p.base_uom_id
  LEFT JOIN uoms pu ON pu.id = p.purchase_uom_id
`;

function mapRow(r: Record<string, unknown>): DocCatalogueCandidate {
  return {
    productId: String(r.product_id),
    sku: String(r.sku ?? ''),
    barcode: r.barcode != null ? String(r.barcode) : null,
    name: String(r.name ?? ''),
    baseUomName: r.base_uom_name != null ? String(r.base_uom_name) : null,
    purchaseUomName: r.purchase_uom_name != null ? String(r.purchase_uom_name) : null,
    isActive: Boolean(r.is_active),
    trackExpiry: Boolean(r.track_expiry),
  };
}

/**
 * Catalogue lookups for DocInt matching.
 * Includes product barcode, product_uoms.barcode, SKU, and supplier_product_code.
 * Does not use cross_tenant_product_mappings.
 */
export const docIntCatalogueLookup = {
  async byBarcode(db: Db, barcode: string): Promise<DocCatalogueCandidate[]> {
    const r = await db.query(
      `SELECT DISTINCT ON (p.id)
       ${COLS}
       ${FROM_PRODUCTS}
       LEFT JOIN product_uoms pum ON pum.product_id = p.id
       WHERE LOWER(TRIM(p.barcode)) = LOWER(TRIM($1))
          OR LOWER(TRIM(COALESCE(pum.barcode, ''))) = LOWER(TRIM($1))
       ORDER BY p.id`,
      [barcode],
    );
    return r.rows.map(mapRow);
  },

  async bySku(db: Db, sku: string): Promise<DocCatalogueCandidate[]> {
    const r = await db.query(
      `SELECT ${COLS} ${FROM_PRODUCTS} WHERE LOWER(TRIM(p.sku)) = LOWER(TRIM($1)) ORDER BY p.id`,
      [sku],
    );
    return r.rows.map(mapRow);
  },

  async bySupplierProductCode(db: Db, code: string): Promise<DocCatalogueCandidate[]> {
    const r = await db.query(
      `SELECT ${COLS} ${FROM_PRODUCTS}
       WHERE LOWER(TRIM(COALESCE(p.supplier_product_code, ''))) = LOWER(TRIM($1))
       ORDER BY p.id`,
      [code],
    );
    return r.rows.map(mapRow);
  },

  async byId(db: Db, productId: string): Promise<DocCatalogueCandidate | null> {
    const r = await db.query(`SELECT ${COLS} ${FROM_PRODUCTS} WHERE p.id = $1`, [productId]);
    return r.rows[0] ? mapRow(r.rows[0]) : null;
  },

  async byExactName(db: Db, description: string): Promise<DocCatalogueCandidate[]> {
    const r = await db.query(
      `SELECT ${COLS} ${FROM_PRODUCTS}
       WHERE COALESCE(p.is_active, TRUE) = TRUE
         AND LOWER(regexp_replace(BTRIM(p.name), '\\s+', ' ', 'g')) = LOWER($1)
       ORDER BY p.id`,
      [description.trim().replace(/\s+/g, ' ')],
    );
    return r.rows.map(mapRow);
  },

  async activeCatalogue(db: Db): Promise<DocCatalogueCandidate[]> {
    const r = await db.query(
      `SELECT ${COLS}
       ${FROM_PRODUCTS}
       WHERE COALESCE(p.is_active, TRUE) = TRUE
       ORDER BY p.id`,
    );
    return r.rows.map(mapRow);
  },

  async descriptionCandidates(
    db: Db,
    description: string,
    limit = 10,
  ): Promise<DocCatalogueCandidate[]> {
    const term = description.trim();
    if (!term) return [];
    const r = await db.query(
      `SELECT ${COLS}
       ${FROM_PRODUCTS}
       WHERE COALESCE(p.is_active, TRUE) = TRUE
         AND p.name ILIKE $1
       ORDER BY
         CASE WHEN LOWER(p.name) = LOWER($2) THEN 0 ELSE 1 END,
         p.name
       LIMIT $3`,
      [`%${term.slice(0, 80)}%`, term.slice(0, 80), limit],
    );
    return r.rows.map(mapRow);
  },
};
