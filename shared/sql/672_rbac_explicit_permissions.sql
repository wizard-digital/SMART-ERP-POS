-- Migration 672: make ticked RBAC permissions the only source of access.
--
-- Runtime authorization no longer falls back to users.role. This migration
-- records the access users had before that change as explicit grants:
--   1. Sync the permission catalog.
--   2. Give system Super Administrator and Administrator the full catalog.
--   3. Translate previously implicit access into the keys that now enforce it.
--   4. Assign users without an active RBAC role to the matching system role.
-- Additive only. Existing grants and assignments are kept.
--
-- Schema version: 672

DO $rbac672$
DECLARE
  v_actor CONSTANT UUID := '00000000-0000-0000-0000-000000000000';
  v_role UUID;
  v_user RECORD;
BEGIN
  IF to_regclass('public.rbac_roles') IS NULL
     OR to_regclass('public.rbac_role_permissions') IS NULL
     OR to_regclass('public.rbac_user_roles') IS NULL
     OR to_regclass('public.rbac_permissions_catalog') IS NULL THEN
    RETURN;
  END IF;

  CREATE TEMP TABLE rbac672_catalog (key VARCHAR(100) PRIMARY KEY, module VARCHAR(50), action VARCHAR(20), description VARCHAR(500)) ON COMMIT DROP;
  INSERT INTO rbac672_catalog (key, module, action, description) VALUES
  ('sales.read', 'sales', 'read', 'View sales transactions'),
  ('sales.create', 'sales', 'create', 'Create new sales'),
  ('sales.update', 'sales', 'update', 'Modify existing sales'),
  ('sales.delete', 'sales', 'delete', 'Delete sales transactions'),
  ('sales.void', 'sales', 'void', 'Void completed sales'),
  ('sales.refund', 'sales', 'refund', 'Refund completed sales'),
  ('sales.exchange', 'sales', 'exchange', 'Exchange wrong products on completed sales'),
  ('sales.export', 'sales', 'export', 'Export sales data'),
  ('sales.approve', 'sales', 'approve', 'Approve sales requiring authorization'),
  ('sales.gift', 'sales', 'gift', 'Issue complimentary (gift / free of charge) sales without tender'),
  ('sales.tax_override', 'sales', 'tax_override', 'Override VAT/tax determination on sales (requires reason + audit)'),
  ('sales.reprint', 'sales', 'reprint', 'Reprint sale receipts'),
  ('sales_departments.read', 'sales_departments', 'read', 'View Sales Departments master'),
  ('sales_departments.manage', 'sales_departments', 'manage', 'Create/edit/archive Sales Departments and mappings'),
  ('sales_departments.override', 'sales_departments', 'override', 'Explicit sale-line Sales Department override'),
  ('sales_departments.correct', 'sales_departments', 'correct', 'Correct historical Sales Department attribution'),
  ('sales.reassign_customer', 'sales', 'update', 'Reassign sale to another customer (wrong customer correction; manager/admin only)'),
  ('sales.tax_restatement', 'sales', 'update', 'Restate tax on posted sales/invoices from DocumentTax (omitted VAT correction; manager/admin/accountant)'),
  ('inventory.read', 'inventory', 'read', 'View inventory levels'),
  ('inventory.create', 'inventory', 'create', 'Create inventory items'),
  ('inventory.update', 'inventory', 'update', 'Modify inventory items'),
  ('inventory.delete', 'inventory', 'delete', 'Delete inventory items'),
  ('inventory.import', 'inventory', 'import', 'Import inventory data'),
  ('inventory.export', 'inventory', 'export', 'Export inventory data'),
  ('inventory.approve', 'inventory', 'approve', 'Approve stock adjustments'),
  ('inventory.batch_expiry_edit', 'inventory', 'update', 'Edit batch expiry dates (SAP master data correction — Batch Management screen only)'),
  ('pos.read', 'pos', 'read', 'Access point of sale'),
  ('pos.create', 'pos', 'create', 'Process transactions'),
  ('pos.void', 'pos', 'void', 'Void POS transactions'),
  ('pos.approve', 'pos', 'approve', 'Approve POS overrides'),
  ('orders.read', 'orders', 'read', 'View POS orders queue'),
  ('orders.create', 'orders', 'create', 'Create POS orders (dispenser)'),
  ('orders.pay', 'orders', 'pay', 'Complete POS orders with payment (cashier)'),
  ('orders.cancel', 'orders', 'cancel', 'Cancel pending POS orders'),
  ('restaurant.read', 'restaurant', 'read', 'View restaurant floor, open checks, and menu'),
  ('restaurant.order', 'restaurant', 'create', 'Create and edit restaurant orders (waiter)'),
  ('restaurant.kitchen', 'restaurant', 'update', 'Send and manage kitchen tickets'),
  ('restaurant.pay', 'restaurant', 'pay', 'Complete restaurant check payment (settlement)'),
  ('restaurant.edit_others', 'restaurant', 'update', 'Open and edit restaurant checks owned by another waiter'),
  ('restaurant.manage', 'restaurant', 'manage', 'Manage restaurant tables and module settings, and cancel checks'),
  ('purchasing.read', 'purchasing', 'read', 'View purchase orders'),
  ('purchasing.create', 'purchasing', 'create', 'Create purchase orders'),
  ('purchasing.update', 'purchasing', 'update', 'Modify purchase orders'),
  ('purchasing.delete', 'purchasing', 'delete', 'Delete purchase orders'),
  ('purchasing.approve', 'purchasing', 'approve', 'Approve purchase orders'),
  ('purchasing.post', 'purchasing', 'post', 'Post goods receipts'),
  ('purchasing.cancel_bill', 'purchasing', 'cancel', 'Cancel unpaid supplier bills (reverse GL so GR can be rebilled)'),
  ('customers.read', 'customers', 'read', 'View customers'),
  ('customers.create', 'customers', 'create', 'Create customers'),
  ('customers.update', 'customers', 'update', 'Modify customers'),
  ('customers.delete', 'customers', 'delete', 'Delete customers'),
  ('customers.export', 'customers', 'export', 'Export customer data'),
  ('customers.adjust', 'customers', 'adjust', 'Adjust customer invoices (credit notes)'),
  ('suppliers.read', 'suppliers', 'read', 'View suppliers'),
  ('suppliers.create', 'suppliers', 'create', 'Create suppliers'),
  ('suppliers.update', 'suppliers', 'update', 'Modify suppliers'),
  ('suppliers.delete', 'suppliers', 'delete', 'Delete suppliers'),
  ('accounting.read', 'accounting', 'read', 'View accounting data'),
  ('accounting.create', 'accounting', 'create', 'Create journal entries'),
  ('accounting.update', 'accounting', 'update', 'Modify accounting records'),
  ('accounting.delete', 'accounting', 'delete', 'Delete accounting records'),
  ('accounting.post', 'accounting', 'post', 'Post journal entries'),
  ('accounting.approve', 'accounting', 'approve', 'Approve accounting transactions'),
  ('accounting.void', 'accounting', 'void', 'Void posted entries'),
  ('accounting.export', 'accounting', 'export', 'Export accounting data'),
  ('accounting.period_manage', 'accounting', 'period_manage', 'Close, reopen, and lock accounting periods'),
  ('accounting.reconcile', 'accounting', 'reconcile', 'Perform account reconciliations (AR, AP, cash, inventory)'),
  ('accounting.chart_manage', 'accounting', 'chart_manage', 'Manage chart of accounts (create, edit, deactivate accounts)'),
  ('accounting.manage', 'accounting', 'manage', 'Manage accounting configuration (cost centers, periods, currencies, WHT, assets, dunning)'),
  ('accounting.opening_balance', 'accounting', 'post', 'Post or correct customer/supplier cutover opening balances (admin assigns to accountants)'),
  ('ownership.read', 'ownership', 'read', 'View ownership register, holdings, dividends, and shareholder loans'),
  ('ownership.manage', 'ownership', 'manage', 'Set legal form and maintain shareholders'),
  ('ownership.issue', 'ownership', 'issue', 'Issue company shares'),
  ('ownership.transfer', 'ownership', 'transfer', 'Record a private share transfer'),
  ('ownership.dividend_approve', 'ownership', 'dividend_approve', 'Approve or declare a dividend'),
  ('reports.read', 'reports', 'read', 'Access reports dashboard'),
  ('reports.create', 'reports', 'create', 'Create custom reports'),
  ('reports.export', 'reports', 'export', 'Export reports to CSV/PDF'),
  ('reports.sales_view', 'reports', 'sales_view', 'View sales reports (daily summary, by cashier, by category, by payment method, voids, refunds)'),
  ('reports.inventory_view', 'reports', 'inventory_view', 'View inventory reports (valuation, stock aging, low stock, expiring, adjustments, waste)'),
  ('reports.financial_view', 'reports', 'financial_view', 'View financial reports (P&L, balance sheet, cash flow, trial balance, business position)'),
  ('reports.purchasing_view', 'reports', 'purchasing_view', 'View purchasing reports (PO summary, supplier cost analysis, goods received)'),
  ('reports.customers_view', 'reports', 'customers_view', 'View customer reports (aging, statements, top customers, purchase history)'),
  ('reports.banking_view', 'reports', 'banking_view', 'View banking reports (transactions, reconciliation, bank statements)'),
  ('reports.hr_view', 'reports', 'hr_view', 'View HR and payroll reports'),
  ('admin.read', 'admin', 'read', 'View admin panel'),
  ('admin.create', 'admin', 'create', 'Create admin resources'),
  ('admin.update', 'admin', 'update', 'Modify admin settings and perform administrator overrides (aged returns, clearance markdown, target self-approval)'),
  ('admin.delete', 'admin', 'delete', 'Delete admin resources'),
  ('system.read', 'system', 'read', 'View system configuration'),
  ('system.update', 'system', 'update', 'Modify system settings'),
  ('system.audit_read', 'system', 'read', 'View audit logs'),
  ('system.users_read', 'system', 'read', 'View users'),
  ('system.users_create', 'system', 'create', 'Create users'),
  ('system.users_update', 'system', 'update', 'Modify users'),
  ('system.users_delete', 'system', 'delete', 'Delete users'),
  ('system.roles_read', 'system', 'read', 'View roles'),
  ('system.roles_create', 'system', 'create', 'Create roles'),
  ('system.roles_update', 'system', 'update', 'Modify roles'),
  ('system.roles_delete', 'system', 'delete', 'Delete roles'),
  ('system.permissions_read', 'system', 'read', 'View permissions catalog'),
  ('banking.read', 'banking', 'read', 'View bank accounts and transactions'),
  ('banking.create', 'banking', 'create', 'Create bank accounts and transactions'),
  ('banking.update', 'banking', 'update', 'Modify bank accounts and transactions'),
  ('banking.delete', 'banking', 'delete', 'Delete bank transactions'),
  ('banking.reconcile', 'banking', 'reconcile', 'Reconcile bank statements'),
  ('banking.import', 'banking', 'import', 'Import bank statements'),
  ('banking.export', 'banking', 'export', 'Export banking data'),
  ('delivery.read', 'delivery', 'read', 'View delivery orders and routes'),
  ('delivery.create', 'delivery', 'create', 'Create delivery orders'),
  ('delivery.update', 'delivery', 'update', 'Update delivery status and assign drivers'),
  ('delivery.delete', 'delivery', 'delete', 'Delete delivery orders'),
  ('invoices.read', 'invoices', 'read', 'View customer invoices'),
  ('pricing.read', 'pricing', 'read', 'View price groups, pricing rules, and categories'),
  ('pricing.manage', 'pricing', 'manage', 'Create and edit price groups, pricing rules, and categories'),
  ('settings.read', 'settings', 'read', 'View application settings'),
  ('settings.update', 'settings', 'update', 'Modify application settings'),
  ('crm.read', 'crm', 'read', 'View CRM data (leads, opportunities, activities)'),
  ('crm.create', 'crm', 'create', 'Create leads and opportunities'),
  ('crm.update', 'crm', 'update', 'Modify CRM records'),
  ('crm.delete', 'crm', 'delete', 'Delete CRM records'),
  ('crm.manage', 'crm', 'manage', 'Manage opportunity pipeline'),
  ('hr.read', 'hr', 'read', 'View HR data (employees, departments, positions, payroll)'),
  ('hr.create', 'hr', 'create', 'Create employees, departments, positions, payroll periods'),
  ('hr.update', 'hr', 'update', 'Modify HR records'),
  ('hr.delete', 'hr', 'delete', 'Delete HR records'),
  ('hr.payroll_process', 'hr', 'payroll_process', 'Process payroll (calculate entries)'),
  ('hr.payroll_post', 'hr', 'payroll_post', 'Post payroll to General Ledger'),
  ('hr.payroll_pay', 'hr', 'payroll_pay', 'Pay salaries (clear Salaries Payable from cash/bank)'),
  ('hr.advance', 'hr', 'advance', 'Issue salary advances and charge cash shortages to employees'),
  ('inventory.manage', 'inventory', 'manage', 'Manage physical stock counts'),
  ('inventory.adjust', 'inventory', 'adjust', 'Perform stock adjustments (add, remove, transfer)'),
  ('kitchen.production.read', 'kitchen', 'read', 'View kitchen production batches'),
  ('kitchen.production.create', 'kitchen', 'create', 'Create and edit draft production batches'),
  ('kitchen.production.post', 'kitchen', 'post', 'Post production batches (issue ingredients + receive finished food)'),
  ('kitchen.production.reverse', 'kitchen', 'void', 'Reverse posted store issues (restore stock and reverse 5150/1300)'),
  ('inventory.transfer.request', 'inventory', 'create', 'Create inter-store transfer requests'),
  ('inventory.transfer.approve', 'inventory', 'approve', 'Approve pending transfer requests'),
  ('inventory.transfer.dispatch', 'inventory', 'post', 'Dispatch approved transfers to transit'),
  ('inventory.transfer.receive', 'inventory', 'post', 'Receive inbound transfers at destination stores'),
  ('inventory.transfer.direct', 'inventory', 'execute', 'Execute transfers immediately without approval workflow'),
  ('inventory.transfer.override', 'inventory', 'manage', 'Emergency override of transfer approval policies'),
  ('inventory.transfer.import', 'inventory', 'create', 'Import signed partner transfer packages (.sptx) into receiving'),
  ('inventory.transfer.resolve_products', 'inventory', 'update', 'Map or create local products for imported partner transfer lines'),
  ('system.trading_partners', 'system', 'manage', 'Manage trusted trading partners, signing keys and transfer policy'),
  ('targets.read', 'targets', 'read', 'View sales targets and achievement'),
  ('targets.manage', 'targets', 'manage', 'Create, edit, submit, amend, cancel, and close sales targets'),
  ('targets.approve', 'targets', 'approve', 'Approve pending sales targets'),
  ('expenses.read', 'expenses', 'read', 'View expenses and expense summaries'),
  ('expenses.create', 'expenses', 'create', 'Create expense entries and claims'),
  ('expenses.update', 'expenses', 'update', 'Modify expense records'),
  ('expenses.delete', 'expenses', 'delete', 'Delete expense records'),
  ('expenses.approve', 'expenses', 'approve', 'Approve or reject expense submissions'),
  ('expenses.export', 'expenses', 'export', 'Export expense data to CSV'),
  ('distribution.read', 'distribution', 'read', 'View sales orders, deliveries, and invoices'),
  ('distribution.create', 'distribution', 'create', 'Create sales orders and deliveries'),
  ('distribution.update', 'distribution', 'update', 'Edit sales orders'),
  ('distribution.delete', 'distribution', 'delete', 'Cancel/delete sales orders'),
  ('distribution.approve', 'distribution', 'approve', 'Approve sales orders'),
  ('quotations.read', 'quotations', 'read', 'View quotations'),
  ('quotations.create', 'quotations', 'create', 'Create quotations'),
  ('quotations.update', 'quotations', 'update', 'Modify quotations'),
  ('quotations.delete', 'quotations', 'delete', 'Delete quotations'),
  ('corrections.read', 'corrections', 'read', 'View correction eligibility and previews'),
  ('corrections.execute', 'corrections', 'execute', 'Execute correction wizards (wrong product, supplier reassignment)');

  INSERT INTO rbac_permissions_catalog (key, module, action, description)
  SELECT key, module, action, description FROM rbac672_catalog
  ON CONFLICT (key) DO UPDATE SET
    module = EXCLUDED.module,
    action = EXCLUDED.action,
    description = EXCLUDED.description;

  CREATE TEMP TABLE rbac672_before ON COMMIT DROP AS
  SELECT role_id, permission_key FROM rbac_role_permissions;

  CREATE TEMP TABLE rbac672_grants (role_id UUID, permission_key VARCHAR(100), PRIMARY KEY (role_id, permission_key)) ON COMMIT DROP;

  -- System administrators previously had every permission through users.role.
  INSERT INTO rbac672_grants
  SELECT r.id, c.key
    FROM rbac_roles r CROSS JOIN rbac672_catalog c
   WHERE r.is_system_role AND r.name IN ('Super Administrator', 'Administrator')
  ON CONFLICT DO NOTHING;

  -- Invoices were reachable with accounting access.
  INSERT INTO rbac672_grants
  SELECT role_id, 'invoices.read' FROM rbac672_before WHERE permission_key = 'accounting.read'
  ON CONFLICT DO NOTHING;

  -- Pricing management moved from settings.update to pricing.manage.
  INSERT INTO rbac672_grants
  SELECT b.role_id, k.key FROM rbac672_before b CROSS JOIN (VALUES ('pricing.read'), ('pricing.manage')) k(key)
   WHERE b.permission_key = 'settings.update'
  ON CONFLICT DO NOTHING;

  INSERT INTO rbac672_grants
  SELECT s.role_id, 'pricing.read'
    FROM rbac672_before s
    JOIN rbac672_before a ON a.role_id = s.role_id AND a.permission_key = 'accounting.read'
   WHERE s.permission_key = 'settings.read'
  ON CONFLICT DO NOTHING;

  -- Chart of accounts editing now uses accounting.chart_manage.
  INSERT INTO rbac672_grants
  SELECT DISTINCT role_id, 'accounting.chart_manage' FROM rbac672_before
   WHERE permission_key IN ('accounting.create', 'accounting.update', 'accounting.delete')
  ON CONFLICT DO NOTHING;

  -- Customer statement export for roles that manage customers.
  INSERT INTO rbac672_grants
  SELECT r.role_id, 'customers.export'
    FROM rbac672_before r
    JOIN rbac672_before u ON u.role_id = r.role_id AND u.permission_key = 'customers.update'
   WHERE r.permission_key = 'customers.read'
  ON CONFLICT DO NOTHING;

  -- Delivery note deletion moved from sales.delete to delivery.delete.
  INSERT INTO rbac672_grants
  SELECT role_id, 'delivery.delete' FROM rbac672_before WHERE permission_key = 'sales.delete'
  ON CONFLICT DO NOTHING;

  -- Stock movement export for roles that maintain inventory.
  INSERT INTO rbac672_grants
  SELECT role_id, 'inventory.export' FROM rbac672_before WHERE permission_key = 'inventory.update'
  ON CONFLICT DO NOTHING;

  -- inventory.approve used to grant the whole transfer workflow. Make those grants explicit.
  INSERT INTO rbac672_grants
  SELECT b.role_id, k.key
    FROM rbac672_before b
   CROSS JOIN (VALUES
     ('inventory.transfer.request'), ('inventory.transfer.approve'), ('inventory.transfer.dispatch'),
     ('inventory.transfer.receive'), ('inventory.transfer.direct'), ('inventory.transfer.override')) k(key)
   WHERE b.permission_key = 'inventory.approve'
  ON CONFLICT DO NOTHING;

  -- Bank reports moved from banking.read to reports.banking_view.
  INSERT INTO rbac672_grants
  SELECT role_id, 'reports.banking_view' FROM rbac672_before WHERE permission_key = 'banking.read'
  ON CONFLICT DO NOTHING;

  -- Roles that relied on the blanket reports.read keep their report access.
  -- Roles that already list specific report categories keep exactly those.
  INSERT INTO rbac672_grants
  SELECT b.role_id, k.key
    FROM rbac672_before b
   CROSS JOIN (VALUES
     ('reports.sales_view'), ('reports.inventory_view'), ('reports.financial_view'),
     ('reports.purchasing_view'), ('reports.customers_view'), ('reports.banking_view'),
     ('reports.export')) k(key)
   WHERE b.permission_key = 'reports.read'
     AND (
       k.key IN ('reports.inventory_view', 'reports.purchasing_view')
       OR NOT EXISTS (
         SELECT 1 FROM rbac_roles w
          WHERE w.id = b.role_id AND w.is_system_role AND w.name = 'Warehouse Clerk'))
     AND NOT EXISTS (
       SELECT 1 FROM rbac672_before v
        WHERE v.role_id = b.role_id
          AND v.permission_key IN ('reports.sales_view', 'reports.inventory_view', 'reports.financial_view',
                                   'reports.purchasing_view', 'reports.customers_view', 'reports.banking_view'))
  ON CONFLICT DO NOTHING;

  DELETE FROM rbac672_grants g USING rbac672_before b
   WHERE b.role_id = g.role_id AND b.permission_key = g.permission_key;

  INSERT INTO rbac_role_permissions (role_id, permission_key, granted_by)
  SELECT role_id, permission_key, v_actor FROM rbac672_grants
  ON CONFLICT (role_id, permission_key) DO NOTHING;

  UPDATE rbac_roles r
     SET version = r.version + 1, updated_at = NOW()
   WHERE r.id IN (SELECT DISTINCT role_id FROM rbac672_grants);

  IF to_regclass('public.rbac_audit_logs') IS NOT NULL THEN
    INSERT INTO rbac_audit_logs (actor_user_id, target_role_id, action, new_state, user_agent)
    SELECT v_actor, role_id, 'role_permissions_updated',
           jsonb_build_object('added', jsonb_agg(permission_key ORDER BY permission_key), 'source', 'migration_672'),
           'migration_672'
      FROM rbac672_grants GROUP BY role_id;
  END IF;

  -- Users with no active assignment previously ran on their legacy users.role.
  FOR v_user IN
    SELECT u.id, upper(u.role::text) AS legacy
      FROM users u
     WHERE u.id NOT IN ('00000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-000000000001')
       AND NOT EXISTS (
         SELECT 1 FROM rbac_user_roles ur
           JOIN rbac_roles r ON r.id = ur.role_id AND r.is_active
          WHERE ur.user_id = u.id AND ur.is_active
            AND (ur.expires_at IS NULL OR ur.expires_at > NOW()))
  LOOP
    v_role := NULL;
    IF v_user.legacy = 'ADMIN' THEN
      SELECT id INTO v_role FROM rbac_roles
       WHERE name IN ('Super Administrator', 'Administrator') AND is_active
       ORDER BY CASE name WHEN 'Super Administrator' THEN 0 ELSE 1 END LIMIT 1;
    ELSIF v_user.legacy = 'MANAGER' THEN
      SELECT id INTO v_role FROM rbac_roles WHERE name = 'Manager' AND is_active;
    ELSIF v_user.legacy = 'CASHIER' THEN
      SELECT id INTO v_role FROM rbac_roles WHERE name = 'Cashier' AND is_active;
    ELSIF v_user.legacy = 'STAFF' THEN
      SELECT id INTO v_role FROM rbac_roles WHERE name = 'Staff' AND is_active;
      IF v_role IS NULL AND NOT EXISTS (SELECT 1 FROM rbac_roles WHERE name = 'Staff') THEN
        INSERT INTO rbac_roles (name, description, is_system_role, created_by, updated_by)
        VALUES ('Staff', 'General staff access carried over from the legacy STAFF role', false, v_actor, v_actor)
        RETURNING id INTO v_role;
        INSERT INTO rbac_role_permissions (role_id, permission_key, granted_by)
        SELECT v_role, c.key, v_actor FROM rbac672_catalog c
         WHERE (c.key LIKE '%.read' AND c.key NOT LIKE 'ownership.%')
            OR c.key IN ('orders.create', 'pos.create', 'restaurant.order', 'restaurant.read',
                         'reports.sales_view', 'reports.inventory_view',
                         'reports.financial_view', 'reports.purchasing_view', 'reports.customers_view',
                         'reports.banking_view', 'reports.export')
        ON CONFLICT DO NOTHING;
      END IF;
    END IF;

    CONTINUE WHEN v_role IS NULL;

    UPDATE rbac_user_roles
       SET is_active = true, expires_at = NULL, assigned_at = NOW(), assigned_by = v_actor
     WHERE id = (
       SELECT id FROM rbac_user_roles
        WHERE user_id = v_user.id AND role_id = v_role
          AND (scope_type IS NULL OR scope_type = 'global') AND scope_id IS NULL
        ORDER BY assigned_at DESC LIMIT 1);
    IF NOT FOUND THEN
      INSERT INTO rbac_user_roles (user_id, role_id, scope_type, assigned_by, is_active)
      VALUES (v_user.id, v_role, 'global', v_actor, true);
    END IF;

    IF to_regclass('public.rbac_audit_logs') IS NOT NULL THEN
      INSERT INTO rbac_audit_logs (actor_user_id, target_user_id, target_role_id, action, new_state, user_agent)
      VALUES (v_actor, v_user.id, v_role, 'user_role_assigned',
              jsonb_build_object('legacyRole', v_user.legacy, 'source', 'migration_672'), 'migration_672');
    END IF;
  END LOOP;

END
$rbac672$;

INSERT INTO schema_version (version)
SELECT 672 WHERE NOT EXISTS (SELECT 1 FROM schema_version WHERE version = 672);
