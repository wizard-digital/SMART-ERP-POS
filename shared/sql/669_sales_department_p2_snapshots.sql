-- Migration 669: P2 Sales Department / operational report snapshots
--
-- - sale_items.kitchen_station: prep-station snapshot (Report E; never live-join products)
-- - sales.order_channel: service channel snapshot (Report F)
-- - expenses.sales_department_id: optional direct expense attribution (Report D)
--   Unmapped expenses remain visible as Unallocated — never invent allocations.
--
-- Schema version: 669

ALTER TABLE sale_items
  ADD COLUMN IF NOT EXISTS kitchen_station VARCHAR(64) NULL;

COMMENT ON COLUMN sale_items.kitchen_station IS
  'Kitchen/prep station code snapshotted at sale finalize for operational Report E. Not Sales Department revenue.';

ALTER TABLE sales
  ADD COLUMN IF NOT EXISTS order_channel VARCHAR(32) NULL;

COMMENT ON COLUMN sales.order_channel IS
  'Service channel snapshotted at finalize (DINE_IN/TAKEAWAY/DELIVERY/etc.) for Report F. Null = legacy/unspecified.';

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'expenses'
  ) THEN
    ALTER TABLE expenses
      ADD COLUMN IF NOT EXISTS sales_department_id UUID NULL;

    IF NOT EXISTS (
      SELECT 1 FROM information_schema.table_constraints
      WHERE table_name = 'expenses'
        AND constraint_name = 'fk_expenses_sales_department'
    ) THEN
      ALTER TABLE expenses
        ADD CONSTRAINT fk_expenses_sales_department
        FOREIGN KEY (sales_department_id)
        REFERENCES sales_departments(id) ON DELETE SET NULL;
    END IF;

    CREATE INDEX IF NOT EXISTS idx_expenses_sales_department
      ON expenses (sales_department_id)
      WHERE sales_department_id IS NOT NULL;

    COMMENT ON COLUMN expenses.sales_department_id IS
      'Optional direct Sales Department attribution for Report D. Null = Unallocated (never auto-allocated).';
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_sale_items_kitchen_station
  ON sale_items (kitchen_station)
  WHERE kitchen_station IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_sales_order_channel
  ON sales (order_channel)
  WHERE order_channel IS NOT NULL;

INSERT INTO schema_version (version)
SELECT 669 WHERE NOT EXISTS (SELECT 1 FROM schema_version WHERE version = 669);
