-- Migration 667: Immutable Sales Department + Product Category snapshots on sale lines
--
-- Historical attribution must NEVER be recalculated from current master data.
-- Legacy rows remain NULL → report as LEGACY / Unassigned / Uncategorized (Legacy).
-- Schema version: 667

-- ── sale_items (finalized economics) ─────────────────────────
ALTER TABLE sale_items
  ADD COLUMN IF NOT EXISTS sales_department_id UUID NULL;

ALTER TABLE sale_items
  ADD COLUMN IF NOT EXISTS sales_department_code VARCHAR(64) NULL;

ALTER TABLE sale_items
  ADD COLUMN IF NOT EXISTS sales_department_name VARCHAR(200) NULL;

ALTER TABLE sale_items
  ADD COLUMN IF NOT EXISTS sales_department_attribution_source VARCHAR(32) NULL;

ALTER TABLE sale_items
  ADD COLUMN IF NOT EXISTS product_category_id UUID NULL;

ALTER TABLE sale_items
  ADD COLUMN IF NOT EXISTS product_category_name VARCHAR(200) NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_name = 'sale_items'
      AND constraint_name = 'fk_sale_items_sales_department'
  ) THEN
    ALTER TABLE sale_items
      ADD CONSTRAINT fk_sale_items_sales_department
      FOREIGN KEY (sales_department_id)
      REFERENCES sales_departments(id) ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_name = 'sale_items'
      AND constraint_name = 'fk_sale_items_product_category_snapshot'
  ) THEN
    ALTER TABLE sale_items
      ADD CONSTRAINT fk_sale_items_product_category_snapshot
      FOREIGN KEY (product_category_id)
      REFERENCES product_categories(id) ON DELETE SET NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_name = 'sale_items'
      AND constraint_name = 'ck_sale_items_sales_department_attribution_source'
  ) THEN
    ALTER TABLE sale_items
      ADD CONSTRAINT ck_sale_items_sales_department_attribution_source
      CHECK (
        sales_department_attribution_source IS NULL
        OR sales_department_attribution_source IN (
          'EXPLICIT',
          'PRODUCT',
          'CATEGORY',
          'REGISTER',
          'STATION',
          'FALLBACK',
          'UNASSIGNED',
          'LEGACY',
          'UNRESOLVED_OFFLINE'
        )
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_sale_items_sales_department
  ON sale_items (sales_department_id)
  WHERE sales_department_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_sale_items_product_category_snapshot
  ON sale_items (product_category_id)
  WHERE product_category_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_sale_items_dept_attribution_source
  ON sale_items (sales_department_attribution_source)
  WHERE sales_department_attribution_source IS NOT NULL;

COMMENT ON COLUMN sale_items.sales_department_id IS
  'Immutable Sales Department FK at finalize. NULL = LEGACY or Unassigned.';
COMMENT ON COLUMN sale_items.sales_department_code IS
  'Department code snapshot at finalize (survives rename).';
COMMENT ON COLUMN sale_items.sales_department_name IS
  'Department display name snapshot at finalize (survives rename).';
COMMENT ON COLUMN sale_items.sales_department_attribution_source IS
  'How department was resolved. LEGACY = pre-feature rows; UNRESOLVED_OFFLINE = offline without local defaults.';
COMMENT ON COLUMN sale_items.product_category_id IS
  'Category FK snapshot at finalize. NULL + null name → Uncategorized (Legacy) in reports — never live-join for history.';
COMMENT ON COLUMN sale_items.product_category_name IS
  'Category name snapshot at finalize.';

-- ── pos_order_items (draft → payment must not lose attribution) ─
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'pos_order_items'
  ) THEN
    ALTER TABLE pos_order_items
      ADD COLUMN IF NOT EXISTS sales_department_id UUID NULL;
    ALTER TABLE pos_order_items
      ADD COLUMN IF NOT EXISTS sales_department_code VARCHAR(64) NULL;
    ALTER TABLE pos_order_items
      ADD COLUMN IF NOT EXISTS sales_department_name VARCHAR(200) NULL;
    ALTER TABLE pos_order_items
      ADD COLUMN IF NOT EXISTS sales_department_attribution_source VARCHAR(32) NULL;
    ALTER TABLE pos_order_items
      ADD COLUMN IF NOT EXISTS product_category_id UUID NULL;
    ALTER TABLE pos_order_items
      ADD COLUMN IF NOT EXISTS product_category_name VARCHAR(200) NULL;
  END IF;
END $$;

COMMENT ON COLUMN pos_order_items.sales_department_id IS
  'Optional draft attribution carried into createSale; server may re-stamp on finalize if absent.';

INSERT INTO schema_version (version)
SELECT 667 WHERE NOT EXISTS (SELECT 1 FROM schema_version WHERE version = 667);
