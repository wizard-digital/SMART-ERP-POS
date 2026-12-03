-- Migration 650: Inventory history profile (tenant visibility mask)
--
-- Default RETAIL — existing tenants unchanged (Sale family visible).
-- DISTRIBUTION hides Sale; enables disbursement (GOODS_ISSUE) in history UI.
-- Not a second ledger — filters the existing stock_movements / product history.

ALTER TABLE system_settings
  ADD COLUMN IF NOT EXISTS history_profile TEXT NOT NULL DEFAULT 'RETAIL';

ALTER TABLE system_settings
  ADD COLUMN IF NOT EXISTS history_families TEXT[] NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'system_settings_history_profile_chk'
  ) THEN
    ALTER TABLE system_settings
      ADD CONSTRAINT system_settings_history_profile_chk
      CHECK (history_profile IN ('RETAIL', 'DISTRIBUTION', 'RESTAURANT', 'CUSTOM'));
  END IF;
END $$;

COMMENT ON COLUMN system_settings.history_profile IS
  'Inventory history visibility preset: RETAIL (default), DISTRIBUTION, RESTAURANT, CUSTOM. '
  'Masks which movement families appear in Movement History / Product History — one ledger.';

COMMENT ON COLUMN system_settings.history_families IS
  'Optional family override when history_profile = CUSTOM. NULL = use preset defaults (or all for CUSTOM).';

INSERT INTO schema_version (version)
SELECT 650 WHERE NOT EXISTS (SELECT 1 FROM schema_version WHERE version = 650);
