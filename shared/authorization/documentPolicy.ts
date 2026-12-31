/**
 * Document and document-flow permission policies.
 * Maps document/entity types to required read permissions (any match grants access).
 */

/** PDF document renderer types → permissions */
export const DOCUMENT_TYPE_PERMISSIONS: Record<string, readonly string[]> = {
  INVOICE: ['invoices.read', 'accounting.read', 'customers.read'],
  RECEIPT: ['sales.read', 'pos.read', 'pos.create', 'sales.reprint', 'orders.pay', 'restaurant.pay'],
  QUOTATION: ['quotations.read'],
  PURCHASE_ORDER: ['purchasing.read', 'accounting.read'],
  GOODS_RECEIPT: ['purchasing.read', 'accounting.read'],
  STORE_ISSUE: ['kitchen.production.read', 'kitchen.production.create', 'kitchen.production.post', 'kitchen.production.reverse', 'inventory.read', 'inventory.adjust'],
  STORE_TRANSFER: [
    'inventory.read',
    'inventory.transfer.request',
    'inventory.transfer.approve',
    'inventory.transfer.dispatch',
    'inventory.transfer.receive',
    'inventory.transfer.direct',
    'inventory.transfer.override',
  ],
  PARTNER_DISPATCH: [
    'inventory.read',
    'inventory.transfer.dispatch',
  ],
  DELIVERY_NOTE: ['delivery.read', 'delivery.create', 'delivery.update', 'quotations.read', 'distribution.read'],
  CREDIT_NOTE: ['customers.read', 'accounting.read', 'invoices.read'],
  CUSTOMER_STATEMENT: ['customers.export', 'accounting.export', 'reports.customers_view'],
  SUPPLIER_STATEMENT: ['suppliers.read', 'reports.purchasing_view'],
  SUPPLIER_INVOICE: ['suppliers.read', 'purchasing.read', 'accounting.read'],
  PAYMENT_VOUCHER: ['banking.read', 'suppliers.read', 'accounting.read'],
  PROFIT_LOSS: ['reports.financial_view', 'accounting.read'],
  BALANCE_SHEET: ['reports.financial_view', 'accounting.read'],
  TRIAL_BALANCE: ['reports.financial_view', 'accounting.read'],
  CASH_FLOW: ['reports.financial_view', 'accounting.read'],
  GENERAL_LEDGER: ['accounting.read'],
  AGED_RECEIVABLES: ['reports.customers_view', 'accounting.read'],
  AGED_PAYABLES: ['suppliers.read', 'accounting.read'],
};

/** Document flow entity types → permissions */
export const ENTITY_FLOW_PERMISSIONS: Record<string, readonly string[]> = {
  QUOTATION: ['quotations.read'],
  SALE: ['sales.read', 'sales.create', 'pos.create', 'sales.reprint', 'orders.pay', 'restaurant.pay'],
  DELIVERY_ORDER: ['delivery.read'],
  DELIVERY_NOTE: ['delivery.read', 'delivery.create', 'delivery.update', 'quotations.read', 'distribution.read'],
  INVOICE: ['invoices.read', 'accounting.read', 'customers.read'],
  PAYMENT: ['customers.read', 'banking.read', 'accounting.read'],
  CREDIT_NOTE: ['customers.read', 'accounting.read'],
  DEBIT_NOTE: ['customers.read', 'accounting.read'],
  PURCHASE_ORDER: ['purchasing.read', 'accounting.read'],
  GOODS_RECEIPT: ['purchasing.read', 'accounting.read'],
  RETURN_GRN: ['purchasing.read', 'accounting.read'],
  SUPPLIER_INVOICE: ['suppliers.read', 'purchasing.read', 'accounting.read'],
  SUPPLIER_PAYMENT: ['suppliers.read', 'purchasing.read', 'accounting.read'],
};

const DEFAULT_DOCUMENT_PERMISSIONS = ['reports.financial_view'] as const;

export function permissionsForDocumentType(documentType: string): readonly string[] {
  return DOCUMENT_TYPE_PERMISSIONS[documentType] ?? DEFAULT_DOCUMENT_PERMISSIONS;
}

export function permissionsForEntityFlow(entityType: string): readonly string[] {
  return ENTITY_FLOW_PERMISSIONS[entityType] ?? DEFAULT_DOCUMENT_PERMISSIONS;
}
