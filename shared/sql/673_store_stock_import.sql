-- Migration 673: store-targeted stock import.
-- Opening inventory stays a cutover. Store stock adds quantity to one store
-- and leaves other stores unchanged.
-- Schema version: 673

ALTER TABLE import_jobs
  DROP CONSTRAINT IF EXISTS import_jobs_entity_type_check;

ALTER TABLE import_jobs
  ADD CONSTRAINT import_jobs_entity_type_check
  CHECK (entity_type IN ('PRODUCT', 'CUSTOMER', 'SUPPLIER', 'STORE_STOCK'));

ALTER TABLE import_jobs
  ADD COLUMN IF NOT EXISTS target_store_location_id UUID;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'store_locations'
  ) AND NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_schema = 'public'
      AND table_name = 'import_jobs'
      AND constraint_name = 'import_jobs_target_store_fk'
  ) THEN
    ALTER TABLE import_jobs
      ADD CONSTRAINT import_jobs_target_store_fk
      FOREIGN KEY (target_store_location_id) REFERENCES store_locations(id);
  END IF;
END $$;

INSERT INTO schema_version (version)
SELECT 673 WHERE NOT EXISTS (SELECT 1 FROM schema_version WHERE version = 673);
