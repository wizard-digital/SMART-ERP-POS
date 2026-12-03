-- Migration 655: Repair missing goods_receipt_items UoM snapshot columns.
-- 415_sap_uom_snapshot_columns.sql was recorded on some DBs without applying
-- the GR ALTER (filename collision / partial apply). History qty SSOT needs
-- base_qty + base_uom_id so multi-UoM products (1 BOX = 100 PCS) balance.

ALTER TABLE goods_receipt_items
  ADD COLUMN IF NOT EXISTS base_qty DECIMAL(15, 4),
  ADD COLUMN IF NOT EXISTS base_uom_id UUID REFERENCES uoms(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS conversion_factor DECIMAL(15, 6) NOT NULL DEFAULT 1;

COMMENT ON COLUMN goods_receipt_items.base_qty IS 'Received quantity in product base unit at posting time';
COMMENT ON COLUMN goods_receipt_items.base_uom_id IS 'Product base UoM at posting time';
COMMENT ON COLUMN goods_receipt_items.conversion_factor IS 'Snapshot of conversion factor at posting time';

CREATE INDEX IF NOT EXISTS idx_gr_items_base_uom ON goods_receipt_items(base_uom_id) WHERE base_uom_id IS NOT NULL;

-- Best-effort backfill for legacy rows (entry qty × factor → base).
UPDATE goods_receipt_items gri
SET
  conversion_factor = COALESCE(
    NULLIF(gri.conversion_factor, 0),
    (
      SELECT NULLIF(pu.conversion_factor, 0)
      FROM product_uoms pu
      WHERE pu.product_id = gri.product_id
        AND pu.uom_id IS NOT DISTINCT FROM gri.uom_id
      LIMIT 1
    ),
    1
  ),
  base_uom_id = COALESCE(
    gri.base_uom_id,
    (SELECT p.base_uom_id FROM products p WHERE p.id = gri.product_id)
  ),
  base_qty = COALESCE(
    gri.base_qty,
    ROUND(
      (
        gri.received_quantity
        * COALESCE(
          NULLIF(gri.conversion_factor, 0),
          (
            SELECT NULLIF(pu.conversion_factor, 0)
            FROM product_uoms pu
            WHERE pu.product_id = gri.product_id
              AND pu.uom_id IS NOT DISTINCT FROM gri.uom_id
            LIMIT 1
          ),
          1
        )
      )::numeric,
      4
    )
  )
WHERE gri.base_qty IS NULL OR gri.base_uom_id IS NULL;

INSERT INTO schema_version (version) VALUES (655) ON CONFLICT DO NOTHING;
