-- Migration 653: Transfer line UoM label integrity — never blank / "Base".
-- Stock qty columns remain base; uom_name is the operator-facing entry unit.
-- Idempotent / safe to re-apply on drift repair.

-- 1) Fill missing uom_id from product base UoM (no JOIN ON target alias).
UPDATE store_transfer_lines stl
SET uom_id = p.base_uom_id
FROM products p
WHERE stl.product_id = p.id
  AND stl.uom_id IS NULL
  AND p.base_uom_id IS NOT NULL;

-- 2) Fill vague/missing names from resolved uom_id → uoms.
UPDATE store_transfer_lines stl
SET uom_name = COALESCE(
  NULLIF(BTRIM(u.symbol), ''),
  NULLIF(BTRIM(u.name), ''),
  'PCS'
)
FROM uoms u
WHERE u.id = stl.uom_id
  AND (
    stl.uom_name IS NULL
    OR BTRIM(stl.uom_name) = ''
    OR LOWER(BTRIM(stl.uom_name)) IN ('base', 'base uom', 'base unit')
  );

-- 3) Force any remaining vague/blank labels to PCS (orphans, no product UoM).
UPDATE store_transfer_lines
SET uom_name = 'PCS'
WHERE uom_name IS NULL
   OR BTRIM(uom_name) = ''
   OR LOWER(BTRIM(uom_name)) IN ('base', 'base uom', 'base unit');

ALTER TABLE store_transfer_lines
  ALTER COLUMN uom_name SET DEFAULT 'PCS';

ALTER TABLE store_transfer_lines
  ALTER COLUMN uom_name SET NOT NULL;

ALTER TABLE store_transfer_lines
  DROP CONSTRAINT IF EXISTS chk_stl_uom_name_not_vague;

ALTER TABLE store_transfer_lines
  ADD CONSTRAINT chk_stl_uom_name_not_vague
  CHECK (
    BTRIM(uom_name) <> ''
    AND LOWER(BTRIM(uom_name)) NOT IN ('base', 'base uom', 'base unit')
  );

INSERT INTO schema_version (version) VALUES (653) ON CONFLICT DO NOTHING;
