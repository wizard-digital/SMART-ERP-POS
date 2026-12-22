-- Migration 666: Sales Department default mappings + tenant policy flags
--
-- Product / category / register / station defaults are OPTIONAL.
-- Station→department mapping is DISABLED by default (ops prep ≠ revenue).
-- Schema version: 666

-- ── Product default ──────────────────────────────────────────
ALTER TABLE products
  ADD COLUMN IF NOT EXISTS default_sales_department_id UUID NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_name = 'products'
      AND constraint_name = 'fk_products_default_sales_department'
  ) THEN
    ALTER TABLE products
      ADD CONSTRAINT fk_products_default_sales_department
      FOREIGN KEY (default_sales_department_id)
      REFERENCES sales_departments(id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_products_default_sales_department
  ON products (default_sales_department_id)
  WHERE default_sales_department_id IS NOT NULL;

COMMENT ON COLUMN products.default_sales_department_id IS
  'Optional default Sales Department for attribution (precedence: after explicit line override).';

-- ── Category default ─────────────────────────────────────────
ALTER TABLE product_categories
  ADD COLUMN IF NOT EXISTS default_sales_department_id UUID NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_name = 'product_categories'
      AND constraint_name = 'fk_product_categories_default_sales_department'
  ) THEN
    ALTER TABLE product_categories
      ADD CONSTRAINT fk_product_categories_default_sales_department
      FOREIGN KEY (default_sales_department_id)
      REFERENCES sales_departments(id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_product_categories_default_sales_department
  ON product_categories (default_sales_department_id)
  WHERE default_sales_department_id IS NOT NULL;

COMMENT ON COLUMN product_categories.default_sales_department_id IS
  'Optional category-level Sales Department default (precedence: after product default).';

-- ── Cash register (terminal) default ─────────────────────────
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'cash_registers'
  ) THEN
    ALTER TABLE cash_registers
      ADD COLUMN IF NOT EXISTS default_sales_department_id UUID NULL;

    IF NOT EXISTS (
      SELECT 1 FROM information_schema.table_constraints
      WHERE table_name = 'cash_registers'
        AND constraint_name = 'fk_cash_registers_default_sales_department'
    ) THEN
      ALTER TABLE cash_registers
        ADD CONSTRAINT fk_cash_registers_default_sales_department
        FOREIGN KEY (default_sales_department_id)
        REFERENCES sales_departments(id) ON DELETE SET NULL;
    END IF;
  END IF;
END $$;

COMMENT ON COLUMN cash_registers.default_sales_department_id IS
  'Optional till default Sales Department (precedence: after category default).';

-- ── Restaurant station optional mapping (opt-in via settings) ─
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'restaurant_stations'
  ) THEN
    ALTER TABLE restaurant_stations
      ADD COLUMN IF NOT EXISTS default_sales_department_id UUID NULL;

    IF NOT EXISTS (
      SELECT 1 FROM information_schema.table_constraints
      WHERE table_name = 'restaurant_stations'
        AND constraint_name = 'fk_restaurant_stations_default_sales_department'
    ) THEN
      ALTER TABLE restaurant_stations
        ADD CONSTRAINT fk_restaurant_stations_default_sales_department
        FOREIGN KEY (default_sales_department_id)
        REFERENCES sales_departments(id) ON DELETE SET NULL;
    END IF;
  END IF;
END $$;

COMMENT ON COLUMN restaurant_stations.default_sales_department_id IS
  'Optional station→department map. Used ONLY when system_settings.sales_department_station_mapping_enabled = TRUE.';

-- ── Tenant policy flags ──────────────────────────────────────
ALTER TABLE system_settings
  ADD COLUMN IF NOT EXISTS sales_department_reporting_enabled BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE system_settings
  ADD COLUMN IF NOT EXISTS sales_department_station_mapping_enabled BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE system_settings
  ADD COLUMN IF NOT EXISTS sales_department_mandatory_attribution BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE system_settings
  ADD COLUMN IF NOT EXISTS sales_department_fallback_id UUID NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_name = 'system_settings'
      AND constraint_name = 'fk_system_settings_sales_department_fallback'
  ) THEN
    ALTER TABLE system_settings
      ADD CONSTRAINT fk_system_settings_sales_department_fallback
      FOREIGN KEY (sales_department_fallback_id)
      REFERENCES sales_departments(id) ON DELETE SET NULL;
  END IF;
END $$;

COMMENT ON COLUMN system_settings.sales_department_reporting_enabled IS
  'When true, Sales Department reporting surfaces are available. Default false.';
COMMENT ON COLUMN system_settings.sales_department_station_mapping_enabled IS
  'When true, restaurant station defaults may attribute sales. Default FALSE — station is ops prep, not revenue.';
COMMENT ON COLUMN system_settings.sales_department_mandatory_attribution IS
  'When true, createSale fails if a line cannot be attributed. Default FALSE — Unassigned allowed.';
COMMENT ON COLUMN system_settings.sales_department_fallback_id IS
  'Optional tenant fallback department (precedence before Unassigned).';

INSERT INTO schema_version (version)
SELECT 666 WHERE NOT EXISTS (SELECT 1 FROM schema_version WHERE version = 666);
