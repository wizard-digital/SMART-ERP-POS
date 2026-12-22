-- Migration 665: Universal Sales Departments (Revenue Centers) master
--
-- Tenant-owned, business-neutral. NO seeded department names.
-- Independent of HR departments, product categories, restaurant stations,
-- store locations, and accounting cost centers.
--
-- Schema version: 665

CREATE TABLE IF NOT EXISTS sales_departments (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code                  VARCHAR(64) NOT NULL,
  name                  VARCHAR(200) NOT NULL,
  description           TEXT NULL,
  parent_id             UUID NULL REFERENCES sales_departments(id) ON DELETE RESTRICT,
  manager_user_id       UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  is_active             BOOLEAN NOT NULL DEFAULT TRUE,
  archived_at           TIMESTAMPTZ NULL,
  effective_from        DATE NULL,
  effective_to          DATE NULL,
  -- Optional till hint only (not identity). FK added defensively below.
  default_cash_register_id UUID NULL,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_sales_departments_code UNIQUE (code),
  CONSTRAINT ck_sales_departments_code_nonempty CHECK (length(trim(code)) > 0),
  CONSTRAINT ck_sales_departments_name_nonempty CHECK (length(trim(name)) > 0),
  CONSTRAINT ck_sales_departments_not_self_parent CHECK (parent_id IS NULL OR parent_id <> id)
);

CREATE INDEX IF NOT EXISTS idx_sales_departments_parent
  ON sales_departments (parent_id);
CREATE INDEX IF NOT EXISTS idx_sales_departments_active
  ON sales_departments (is_active) WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_sales_departments_archived
  ON sales_departments (archived_at) WHERE archived_at IS NOT NULL;

COMMENT ON TABLE sales_departments IS
  'Universal tenant-defined Sales Departments / Revenue Centers. Never seed business-type names.';
COMMENT ON COLUMN sales_departments.code IS
  'Tenant-unique department code (DB-per-tenant isolation).';
COMMENT ON COLUMN sales_departments.parent_id IS
  'Optional hierarchy. Circular parents rejected in service layer.';
COMMENT ON COLUMN sales_departments.archived_at IS
  'Soft archive. Historical sale snapshots remain readable; hard delete blocked when referenced.';
COMMENT ON COLUMN sales_departments.default_cash_register_id IS
  'Optional default till association hint — not a sales attribution dimension.';

-- cash_registers DDL is legacy/bootstrap in some tenants; add FK only when present.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'cash_registers'
  ) AND NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_name = 'sales_departments'
      AND constraint_name = 'fk_sales_departments_default_register'
  ) THEN
    ALTER TABLE sales_departments
      ADD CONSTRAINT fk_sales_departments_default_register
      FOREIGN KEY (default_cash_register_id) REFERENCES cash_registers(id) ON DELETE SET NULL;
  END IF;
END $$;

INSERT INTO schema_version (version)
SELECT 665 WHERE NOT EXISTS (SELECT 1 FROM schema_version WHERE version = 665);
