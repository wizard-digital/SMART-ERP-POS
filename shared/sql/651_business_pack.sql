-- Migration 651: Business pack stamp (platform provision template audit)
--
-- Records which platform pack seeded L2/L3 defaults. Defaults RETAIL_POS.
-- Does not invent engines — pack application updates existing flag columns.

ALTER TABLE system_settings
  ADD COLUMN IF NOT EXISTS business_pack TEXT NOT NULL DEFAULT 'RETAIL_POS';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'system_settings_business_pack_chk'
  ) THEN
    ALTER TABLE system_settings
      ADD CONSTRAINT system_settings_business_pack_chk
      CHECK (business_pack IN ('RETAIL_POS', 'RESTAURANT', 'INVENTORY_DISTRIBUTION'));
  END IF;
END $$;

COMMENT ON COLUMN system_settings.business_pack IS
  'Platform pack applied at provision (RETAIL_POS / RESTAURANT / INVENTORY_DISTRIBUTION). '
  'Audit only — live toggles remain the individual engine columns; Settings can override.';

INSERT INTO schema_version (version)
SELECT 651 WHERE NOT EXISTS (SELECT 1 FROM schema_version WHERE version = 651);
