/**
 * Permission groups shared by server route guards and client data hooks.
 * Holding any key in a group grants that access.
 */

/** Workflows that need to pick a customer. */
export const CUSTOMER_LOOKUP_PERMISSIONS = [
  'customers.read',
  'customers.create',
  'customers.update',
  'pos.read',
  'pos.create',
  'sales.create',
  'sales.reassign_customer',
  'orders.pay',
  'restaurant.order',
  'restaurant.pay',
  'quotations.create',
  'quotations.update',
  'distribution.read',
  'distribution.create',
  'distribution.update',
  'delivery.create',
  'delivery.update',
  'crm.read',
  'invoices.read',
  'accounting.read',
  'accounting.post',
  'pricing.read',
  'pricing.manage',
  'reports.customers_view',
  'reports.sales_view',
  'reports.financial_view',
] as const;

/** Workflows that need to pick a supplier. */
export const SUPPLIER_LOOKUP_PERMISSIONS = [
  'suppliers.read',
  'suppliers.create',
  'suppliers.update',
  'purchasing.read',
  'purchasing.create',
  'purchasing.update',
  'purchasing.post',
  'purchasing.approve',
  'accounting.read',
  'accounting.create',
  'inventory.create',
  'inventory.update',
  'reports.purchasing_view',
  'reports.inventory_view',
] as const;

export const CUSTOMER_DETAIL_PERMISSIONS = [
  'customers.read',
  'accounting.read',
  'invoices.read',
  'reports.customers_view',
] as const;

export const INVOICE_READ_PERMISSIONS = ['invoices.read', 'accounting.read'] as const;

/** Customer screens list that customer's invoices. */
export const CUSTOMER_INVOICE_READ_PERMISSIONS = [
  ...INVOICE_READ_PERMISSIONS,
  'customers.read',
] as const;

export const DEPOSIT_READ_PERMISSIONS = [
  'customers.read',
  'accounting.read',
  'invoices.read',
  'pos.create',
  'sales.create',
] as const;

export const DEPOSIT_WRITE_PERMISSIONS = [
  'customers.update',
  'accounting.create',
  'accounting.post',
  'sales.create',
] as const;

export const CASH_REGISTER_OPERATE_PERMISSIONS = [
  'pos.create',
  'sales.create',
  'orders.pay',
  'restaurant.pay',
  'pos.approve',
] as const;

export const CASH_REGISTER_READ_PERMISSIONS = [
  ...CASH_REGISTER_OPERATE_PERMISSIONS,
  'pos.read',
  'accounting.read',
  'system.read',
  'settings.update',
] as const;

export const PURCHASING_READ_PERMISSIONS = [
  'purchasing.read',
  'purchasing.create',
  'purchasing.update',
  'purchasing.approve',
  'purchasing.post',
  'accounting.read',
] as const;

export const SUPPLIER_PAYMENT_READ_PERMISSIONS = [
  'accounting.read',
  'suppliers.read',
  'purchasing.read',
  'purchasing.create',
] as const;

export const DELIVERY_NOTE_READ_PERMISSIONS = [
  'delivery.read',
  'delivery.create',
  'delivery.update',
  'quotations.read',
  'distribution.read',
] as const;

export const STOCK_MOVEMENT_READ_PERMISSIONS = [
  'inventory.read',
  'inventory.adjust',
  'inventory.approve',
  'inventory.manage',
  'purchasing.read',
  'accounting.read',
] as const;

export const ACCOUNTING_READ_PERMISSIONS = [
  'accounting.read',
  'accounting.create',
  'accounting.update',
  'accounting.post',
  'accounting.approve',
  'accounting.manage',
  'accounting.reconcile',
  'accounting.period_manage',
  'accounting.chart_manage',
] as const;

export const TAX_LOOKUP_PERMISSIONS = [
  ...ACCOUNTING_READ_PERMISSIONS,
  'pos.read',
  'pos.create',
  'sales.create',
  'orders.create',
  'orders.pay',
  'restaurant.order',
  'restaurant.pay',
  'inventory.read',
  'inventory.create',
  'inventory.update',
  'quotations.create',
  'quotations.update',
  'distribution.create',
  'distribution.update',
  'invoices.read',
] as const;

export const WHT_LOOKUP_PERMISSIONS = [
  ...ACCOUNTING_READ_PERMISSIONS,
  'customers.read',
  'customers.create',
  'customers.update',
  'suppliers.read',
  'suppliers.create',
  'suppliers.update',
  'purchasing.read',
  'purchasing.create',
  'reports.financial_view',
  'pos.create',
  'sales.create',
  'orders.create',
  'orders.pay',
  'restaurant.pay',
] as const;

export const PRICING_READ_PERMISSIONS = ['pricing.read', 'pricing.manage'] as const;

export const PRICE_CALCULATION_PERMISSIONS = [
  ...PRICING_READ_PERMISSIONS,
  'pos.read',
  'pos.create',
  'sales.create',
  'orders.create',
  'orders.pay',
  'restaurant.order',
  'restaurant.pay',
  'quotations.create',
  'quotations.update',
  'distribution.create',
  'distribution.update',
  'accounting.create',
] as const;

export const PRICE_GROUP_LOOKUP_PERMISSIONS = [
  ...PRICE_CALCULATION_PERMISSIONS,
  'customers.read',
  'customers.create',
  'customers.update',
] as const;

export const CATEGORY_LOOKUP_PERMISSIONS = [
  ...PRICING_READ_PERMISSIONS,
  'inventory.read',
  'inventory.create',
  'inventory.update',
  'purchasing.read',
  'purchasing.create',
  'pos.read',
  'pos.create',
  'restaurant.read',
  'restaurant.order',
  'restaurant.manage',
  'sales_departments.read',
  'sales_departments.manage',
  'reports.inventory_view',
  'reports.sales_view',
  'reports.financial_view',
  'targets.manage',
] as const;

export const CATEGORY_CREATE_PERMISSIONS = [
  'pricing.manage',
  'inventory.create',
  'inventory.update',
] as const;

export const INVOICE_SETTINGS_READ_PERMISSIONS = [
  ...TAX_LOOKUP_PERMISSIONS,
  'sales.read',
  'sales.reprint',
  'restaurant.read',
  'system.read',
  'settings.read',
  'admin.update',
  'customers.read',
  'quotations.read',
  'distribution.read',
] as const;

/** Inventory policy fields (transfer, expiry, quarantine) read on Inventory screens. */
export const INVENTORY_POLICY_READ_PERMISSIONS = [
  'inventory.read',
  'inventory.adjust',
  'inventory.manage',
  'admin.update',
  'system.read',
] as const;

/** Workflows that pick a staff member by name. */
export const USER_DIRECTORY_PERMISSIONS = ['system.users_read', 'targets.manage', 'delivery.update', 'reports.sales_view'] as const;

export const DATA_MANAGEMENT_PERMISSIONS = ['admin.read', 'admin.create', 'admin.update', 'admin.delete'] as const;

export const ROLE_LIST_PERMISSIONS = [
  'system.roles_read',
  'system.roles_create',
  'system.roles_update',
  'system.users_create',
  'system.users_update',
] as const;

export const LIQUIDITY_WRITE_PERMISSIONS = ['banking.create', 'banking.update', 'banking.reconcile', 'accounting.manage'] as const;

/** GL repair endpoints under /api/system/gl require every listed key. */
export const GL_REPAIR_PERMISSIONS = ['system.read', 'accounting.update'] as const;

export const ROLE_MANAGEMENT_PERMISSIONS = ['system.roles_read', 'system.roles_update'] as const;

/** system.read opens the full Settings page; the others open only their own tab. */
export const SETTINGS_PAGE_PERMISSIONS = [
  'system.read',
  'system.users_read',
  'system.trading_partners',
  'settings.update',
  'sales_departments.read',
  'sales_departments.manage',
  ...DATA_MANAGEMENT_PERMISSIONS,
] as const;

export const SALES_DEPARTMENT_READ_PERMISSIONS = ['sales_departments.read', 'sales_departments.manage'] as const;

/** Workflows that pick a sales department. */
export const SALES_DEPARTMENT_LOOKUP_PERMISSIONS = [
  ...SALES_DEPARTMENT_READ_PERMISSIONS,
  'sales_departments.correct',
  'sales_departments.override',
] as const;

export const CHART_OF_ACCOUNTS_READ_PERMISSIONS = ['accounting.chart_manage', 'accounting.read'] as const;

/** Bank account screens pick a GL account to link or offset. */
export const CHART_OF_ACCOUNTS_LOOKUP_PERMISSIONS = [
  ...CHART_OF_ACCOUNTS_READ_PERMISSIONS,
  'banking.read',
  'banking.create',
  'banking.update',
] as const;

export const ACCOUNTING_PERIOD_READ_PERMISSIONS = ['accounting.period_manage', 'accounting.read'] as const;

export const JE_APPROVAL_PERMISSIONS = ['accounting.post', 'accounting.manage', 'accounting.read'] as const;

/** Reconciliation lanes, governance dashboard and exception traces. */
export const RECONCILIATION_PERMISSIONS = ['accounting.reconcile'] as const;

/** Retail POS terminal. */
export const POS_ACCESS_PERMISSIONS = ['pos.read', 'pos.create'] as const;

/** Restaurant floor. */
export const RESTAURANT_FLOOR_PERMISSIONS = ['restaurant.read', 'restaurant.order'] as const;

/** Selling catalog mirrored for offline POS and restaurant use. */
export const POS_CATALOG_PERMISSIONS = [...POS_ACCESS_PERMISSIONS, ...RESTAURANT_FLOOR_PERMISSIONS] as const;

/** Offline sale stamping needs department names and the attribution policy. */
export const SALES_DEPARTMENT_ATTRIBUTION_PERMISSIONS = [
  ...SALES_DEPARTMENT_READ_PERMISSIONS,
  ...POS_CATALOG_PERMISSIONS,
] as const;

export const KITCHEN_PRODUCTION_PERMISSIONS = [
  'kitchen.production.read',
  'kitchen.production.create',
  'kitchen.production.post',
] as const;

export const EXPENSE_CATEGORY_LOOKUP_PERMISSIONS = ['expenses.read', 'expenses.create'] as const;

export const PAYMENT_ACCOUNT_LOOKUP_PERMISSIONS = ['expenses.read', 'accounting.manage'] as const;

export const MASTER_UOM_LOOKUP_PERMISSIONS = ['inventory.read', 'inventory.create', 'inventory.update'] as const;
