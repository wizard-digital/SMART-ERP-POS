-- Migration 670: audit_log CHECK constraints match shared/types/audit.ts (EntityType, AuditAction)
--
-- 1. entity_type: EntityType includes 'SALES_DEPARTMENT' (Sales Departments, 665–669), but
--    audit_log_entity_type_check did not, so every Sales Department audit insert was rejected.
-- 2. action: 583 added 'TAX_OVERRIDE'; 586 later recreated audit_log_action_check from an older
--    list and dropped it, so sale tax-override audits have been rejected since 586.
--
-- Rejected audit inserts are swallowed by safeLogAudit ("non-fatal"), i.e. history was lost.
-- Both lists are supersets of what they replace, so existing rows stay valid.
-- Guarded by auditConstraintSsot.realpg.test.ts (constraint == TS union).
--
-- Schema version: 670

DO $$
BEGIN
  IF to_regclass('public.audit_log') IS NOT NULL THEN
    ALTER TABLE audit_log DROP CONSTRAINT IF EXISTS audit_log_entity_type_check;
    ALTER TABLE audit_log ADD CONSTRAINT audit_log_entity_type_check CHECK (
      entity_type IN (
        'SALE', 'INVOICE', 'PAYMENT', 'PRODUCT', 'CUSTOMER', 'SUPPLIER', 'USER',
        'PURCHASE_ORDER', 'GOODS_RECEIPT', 'INVENTORY_ADJUSTMENT', 'BATCH', 'PRICING',
        'DISCOUNT', 'SETTINGS', 'REPORT', 'SYSTEM', 'LEAD', 'OPPORTUNITY', 'ACTIVITY',
        'OPPORTUNITY_DOCUMENT', 'DEPARTMENT', 'SALES_DEPARTMENT', 'POSITION', 'EMPLOYEE',
        'PAYROLL_PERIOD', 'PAYROLL_ENTRY', 'SALES_ORDER', 'DELIVERY'
      )
    ) NOT VALID;
    ALTER TABLE audit_log VALIDATE CONSTRAINT audit_log_entity_type_check;

    ALTER TABLE audit_log DROP CONSTRAINT IF EXISTS audit_log_action_check;
    ALTER TABLE audit_log ADD CONSTRAINT audit_log_action_check CHECK (
      action IN (
        'CREATE', 'UPDATE', 'DELETE', 'VOID', 'CANCEL', 'REFUND', 'EXCHANGE',
        'LOGIN', 'LOGOUT', 'LOGIN_FAILED', 'PASSWORD_CHANGE', 'PERMISSION_CHANGE',
        'APPROVE', 'REJECT', 'RESTORE', 'ARCHIVE', 'EXPORT', 'IMPORT',
        'OPEN_DRAWER', 'CLOSE_SHIFT', 'ADJUST_INVENTORY', 'PRICE_CHANGE',
        'PRICE_OVERRIDE', 'TAX_OVERRIDE', 'STATUS_CHANGE', 'FINALIZE', 'REMOVE', 'REPRINT'
      )
    ) NOT VALID;
    ALTER TABLE audit_log VALIDATE CONSTRAINT audit_log_action_check;
  END IF;
END $$;

INSERT INTO schema_version (version)
SELECT 670 WHERE NOT EXISTS (SELECT 1 FROM schema_version WHERE version = 670);
