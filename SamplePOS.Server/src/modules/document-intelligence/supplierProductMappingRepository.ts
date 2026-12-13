import type { Pool, PoolClient } from 'pg';

type Db = Pool | PoolClient;

export interface SupplierProductMapping {
  id: string;
  supplierId: string;
  supplierProductCode: string;
  localProductId: string;
  approvedDescription: string | null;
  packSize: string | null;
  purchaseUomId: string | null;
  isActive: boolean;
  approvedBy: string | null;
  approvedAt: string | null;
  source: string;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

function mapRow(r: Record<string, unknown>): SupplierProductMapping {
  return {
    id: String(r.id),
    supplierId: String(r.supplier_id),
    supplierProductCode: String(r.supplier_product_code),
    localProductId: String(r.local_product_id),
    approvedDescription: r.approved_description != null ? String(r.approved_description) : null,
    packSize: r.pack_size != null ? String(r.pack_size) : null,
    purchaseUomId: r.purchase_uom_id != null ? String(r.purchase_uom_id) : null,
    isActive: Boolean(r.is_active),
    approvedBy: r.approved_by != null ? String(r.approved_by) : null,
    approvedAt: r.approved_at != null ? String(r.approved_at) : null,
    source: String(r.source ?? 'MANUAL_REVIEW'),
    notes: r.notes != null ? String(r.notes) : null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

const SELECT = `
  SELECT id, supplier_id, supplier_product_code, local_product_id,
         approved_description, pack_size, purchase_uom_id, is_active,
         approved_by, approved_at, source, notes, created_at, updated_at
  FROM supplier_product_mappings
`;

export const supplierProductMappingRepository = {
  async findActive(
    db: Db,
    supplierId: string,
    supplierProductCode: string,
  ): Promise<SupplierProductMapping | null> {
    const r = await db.query(
      `${SELECT}
       WHERE supplier_id = $1
         AND is_active = TRUE
         AND lower(trim(supplier_product_code)) = lower(trim($2))
       LIMIT 1`,
      [supplierId, supplierProductCode],
    );
    return r.rows[0] ? mapRow(r.rows[0]) : null;
  },

  async listForSupplier(db: Db, supplierId: string, includeInactive = false): Promise<SupplierProductMapping[]> {
    const r = await db.query(
      `${SELECT}
       WHERE supplier_id = $1
         AND ($2::boolean OR is_active = TRUE)
       ORDER BY supplier_product_code ASC, created_at DESC`,
      [supplierId, includeInactive],
    );
    return r.rows.map(mapRow);
  },

  /**
   * Approve mapping: deactivate any prior active row for same supplier+code, then insert.
   * Preserves history (no silent overwrite of prior mapping identity).
   */
  async approve(
    db: Db,
    input: {
      supplierId: string;
      supplierProductCode: string;
      localProductId: string;
      purchaseUomId?: string | null;
      approvedDescription?: string | null;
      packSize?: string | null;
      notes?: string | null;
      approvedBy: string;
      source?: 'MANUAL_REVIEW' | 'AUTO_SUGGEST_ACCEPTED' | 'IMPORT';
    },
  ): Promise<SupplierProductMapping> {
    await db.query(
      `UPDATE supplier_product_mappings
       SET is_active = FALSE,
           deactivated_by = $3,
           deactivated_at = NOW(),
           updated_at = NOW()
       WHERE supplier_id = $1
         AND is_active = TRUE
         AND lower(trim(supplier_product_code)) = lower(trim($2))`,
      [input.supplierId, input.supplierProductCode, input.approvedBy],
    );

    const r = await db.query(
      `INSERT INTO supplier_product_mappings (
         supplier_id, supplier_product_code, local_product_id,
         approved_description, pack_size, purchase_uom_id,
         is_active, approved_by, approved_at, source, notes
       ) VALUES ($1,$2,$3,$4,$5,$6, TRUE, $7, NOW(), $8, $9)
       RETURNING id, supplier_id, supplier_product_code, local_product_id,
                 approved_description, pack_size, purchase_uom_id, is_active,
                 approved_by, approved_at, source, notes, created_at, updated_at`,
      [
        input.supplierId,
        input.supplierProductCode.trim(),
        input.localProductId,
        input.approvedDescription ?? null,
        input.packSize ?? null,
        input.purchaseUomId ?? null,
        input.approvedBy,
        input.source ?? 'MANUAL_REVIEW',
        input.notes ?? null,
      ],
    );
    return mapRow(r.rows[0]);
  },

  async deactivate(db: Db, id: string, userId: string): Promise<boolean> {
    const r = await db.query(
      `UPDATE supplier_product_mappings
       SET is_active = FALSE, deactivated_by = $2, deactivated_at = NOW(), updated_at = NOW()
       WHERE id = $1 AND is_active = TRUE`,
      [id, userId],
    );
    return (r.rowCount ?? 0) > 0;
  },
};
