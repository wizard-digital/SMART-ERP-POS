-- Migration 648: Requisition & approval engine (tenant opt-in)
--
-- Default OFF. Requires Multistore at the capability layer — fulfillment stays on
-- existing store transfers (no parallel stock mover). UI/API dark until enabled.

ALTER TABLE system_settings
  ADD COLUMN IF NOT EXISTS requisition_engine_enabled BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN system_settings.requisition_engine_enabled IS
  'When true, Requisition & approval engine is available (request/approve; fulfill via Multistore transfers). '
  'Default false. Capability catalog requires is_multistore_enabled; not a second inventory engine.';

INSERT INTO schema_version (version)
SELECT 648 WHERE NOT EXISTS (SELECT 1 FROM schema_version WHERE version = 648);
