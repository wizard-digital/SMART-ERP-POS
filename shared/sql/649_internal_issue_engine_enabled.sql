-- Migration 649: Internal disbursement / Store Issue engine (tenant opt-in)
--
-- Default OFF. Decouples Store Issue (5150) from Restaurant mode so inventory-only
-- tenants can disburse after custody. Restaurant tenants keep access via restaurant
-- OR this flag (no regression). Not a second stock mover — same store_issue_* tables.

ALTER TABLE system_settings
  ADD COLUMN IF NOT EXISTS internal_issue_engine_enabled BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN system_settings.internal_issue_engine_enabled IS
  'When true, Internal disbursement (Store Issue to expense 5150) is available without Restaurant mode. '
  'Default false. Effective Store Issue access = restaurant_mode_enabled OR this flag. '
  'Uses existing store_issue documents — not a parallel inventory engine.';

INSERT INTO schema_version (version)
SELECT 649 WHERE NOT EXISTS (SELECT 1 FROM schema_version WHERE version = 649);
