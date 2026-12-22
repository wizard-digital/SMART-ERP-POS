-- Migration 668: Authorized Sales Department attribution corrections + RBAC seeds
--
-- Corrections preserve prior values in history. Never silent rewrite.
-- Schema version: 668

CREATE TABLE IF NOT EXISTS sales_department_attribution_corrections (
  id                          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_item_id                UUID NOT NULL REFERENCES sale_items(id) ON DELETE CASCADE,
  old_sales_department_id     UUID NULL,
  old_sales_department_code   VARCHAR(64) NULL,
  old_sales_department_name   VARCHAR(200) NULL,
  old_attribution_source      VARCHAR(32) NULL,
  new_sales_department_id     UUID NULL REFERENCES sales_departments(id) ON DELETE RESTRICT,
  new_sales_department_code   VARCHAR(64) NULL,
  new_sales_department_name   VARCHAR(200) NULL,
  new_attribution_source      VARCHAR(32) NOT NULL DEFAULT 'EXPLICIT',
  reason                      TEXT NOT NULL,
  corrected_by                UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  corrected_at                TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sd_attr_corrections_sale_item
  ON sales_department_attribution_corrections (sale_item_id);
CREATE INDEX IF NOT EXISTS idx_sd_attr_corrections_corrected_at
  ON sales_department_attribution_corrections (corrected_at DESC);

COMMENT ON TABLE sales_department_attribution_corrections IS
  'Authorized historical Sales Department attribution corrections. Original values retained.';

-- RBAC permissions (no hardcoded department names — capability only)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'rbac_permissions') THEN
    INSERT INTO rbac_permissions (key, module, action, description)
    VALUES
      ('sales_departments.read', 'sales_departments', 'read', 'View Sales Departments master'),
      ('sales_departments.manage', 'sales_departments', 'manage', 'Create/edit/archive Sales Departments and mappings'),
      ('sales_departments.override', 'sales_departments', 'override', 'Explicit sale-line Sales Department override'),
      ('sales_departments.correct', 'sales_departments', 'correct', 'Correct historical Sales Department attribution')
    ON CONFLICT (key) DO NOTHING;

    -- Grant manage/read to Admin + Manager seeded roles when present
    INSERT INTO rbac_role_permissions (role_id, permission_key, granted_by)
    SELECT r.id, p.key, '00000000-0000-0000-0000-000000000000'
    FROM rbac_roles r
    CROSS JOIN (
      VALUES
        ('sales_departments.read'),
        ('sales_departments.manage'),
        ('sales_departments.override'),
        ('sales_departments.correct')
    ) AS p(key)
    WHERE lower(r.name) IN ('super administrator', 'administrator', 'admin', 'manager')
    ON CONFLICT DO NOTHING;
  END IF;
END $$;

INSERT INTO schema_version (version)
SELECT 668 WHERE NOT EXISTS (SELECT 1 FROM schema_version WHERE version = 668);
