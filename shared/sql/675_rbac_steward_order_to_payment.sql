-- 675: Steward / Distributor can complete POS in Order-to-Payment mode.
-- Create, queue, and pay own orders only. Still no cost view or org-wide sales.

INSERT INTO rbac_role_permissions (role_id, permission_key, granted_by)
SELECT r.id, p.key, '00000000-0000-0000-0000-000000000001'
FROM rbac_roles r
CROSS JOIN (VALUES
  ('orders.create'),
  ('orders.read'),
  ('orders.pay')
) AS p(key)
WHERE r.name = 'Steward / Distributor'
  AND COALESCE(r.is_system_role, true) = true
ON CONFLICT (role_id, permission_key) DO NOTHING;

INSERT INTO schema_version (version)
SELECT 675 WHERE NOT EXISTS (SELECT 1 FROM schema_version WHERE version = 675);
