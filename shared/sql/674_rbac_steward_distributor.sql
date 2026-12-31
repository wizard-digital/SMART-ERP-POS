-- 674: Steward / Distributor role + inventory.cost_view
-- Sell and search stock. Never see cost, margin, or other users' sales.

INSERT INTO rbac_permissions_catalog (key, module, action, description)
VALUES
  ('inventory.cost_view', 'inventory', 'read', 'View product cost, margin, and inventory valuation')
ON CONFLICT (key) DO UPDATE SET
  module = EXCLUDED.module,
  action = EXCLUDED.action,
  description = EXCLUDED.description;

-- Cost visibility for roles that already manage valuation or finance.
INSERT INTO rbac_role_permissions (role_id, permission_key, granted_by)
SELECT r.id, 'inventory.cost_view', '00000000-0000-0000-0000-000000000001'
FROM rbac_roles r
WHERE COALESCE(r.is_system_role, true) = true
  AND LOWER(r.name) IN (
    'super administrator',
    'administrator',
    'admin',
    'super admin',
    'manager',
    'accountant',
    'warehouse clerk',
    'auditor'
  )
ON CONFLICT (role_id, permission_key) DO NOTHING;

INSERT INTO rbac_roles (name, description, is_system_role, created_by, updated_by)
VALUES (
  'Steward / Distributor',
  'Sell and search inventory. Own sales only. No cost, margin, or other users'' sales.',
  true,
  '00000000-0000-0000-0000-000000000001',
  '00000000-0000-0000-0000-000000000001'
)
ON CONFLICT (name) DO UPDATE SET
  description = EXCLUDED.description,
  is_system_role = true;

INSERT INTO rbac_role_permissions (role_id, permission_key, granted_by)
SELECT r.id, p.key, '00000000-0000-0000-0000-000000000001'
FROM rbac_roles r
CROSS JOIN (VALUES
  ('pos.read'),
  ('pos.create'),
  ('sales.create'),
  ('customers.read'),
  ('customers.create'),
  ('inventory.read'),
  ('settings.read'),
  ('reports.sales_view')
) AS p(key)
WHERE r.name = 'Steward / Distributor'
  AND COALESCE(r.is_system_role, true) = true
ON CONFLICT (role_id, permission_key) DO NOTHING;

-- Keep the system Steward / Distributor role on the default profile.
DELETE FROM rbac_role_permissions rp
USING rbac_roles r
WHERE rp.role_id = r.id
  AND r.name = 'Steward / Distributor'
  AND COALESCE(r.is_system_role, true) = true
  AND rp.permission_key NOT IN (
    'pos.read',
    'pos.create',
    'sales.create',
    'customers.read',
    'customers.create',
    'inventory.read',
    'settings.read',
    'reports.sales_view'
  );

INSERT INTO schema_version (version)
SELECT 674 WHERE NOT EXISTS (SELECT 1 FROM schema_version WHERE version = 674);
