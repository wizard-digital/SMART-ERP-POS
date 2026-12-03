-- Migration 652: Store transfer / Internal Supply unit of entry (SAP-style).
-- quantity / quantity_approved / dispatched / received remain BASE inventory SSOT.
-- uom_* snapshots how the operator requested (BOX, CARTON, PACK, PCS, …).

ALTER TABLE store_transfer_lines
  ADD COLUMN IF NOT EXISTS uom_id UUID NULL REFERENCES uoms(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS uom_name VARCHAR(64) NULL,
  ADD COLUMN IF NOT EXISTS conversion_factor NUMERIC(18, 6) NOT NULL DEFAULT 1;

COMMENT ON COLUMN store_transfer_lines.uom_id IS
  'Unit of entry for requested qty. Stock columns stay in base UoM.';
COMMENT ON COLUMN store_transfer_lines.uom_name IS
  'Display name/symbol of the unit of entry at request time.';
COMMENT ON COLUMN store_transfer_lines.conversion_factor IS
  'Display qty × factor = base qty. Default 1 = base UoM.';

INSERT INTO schema_version (version) VALUES (652) ON CONFLICT DO NOTHING;
