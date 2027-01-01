// System Settings TypeScript Interfaces

import {
    parsePosSessionPolicy,
    type PosSessionPolicy,
} from '../pos/posSessionPolicySsot.js';
import {
    normalizeHistoryFamilies,
    normalizeHistoryProfileId,
} from '../inventory/historyProfileSsot.js';
import { normalizeTenantBusinessPackId } from '../capabilities/tenantBusinessPackSsot.js';

export interface TaxRate {
    name: string;
    rate: number;
    default?: boolean;
    description?: string;
}

export interface SystemSettings {
    id: string;

    // General Settings
    businessName: string;
    currencyCode: string;
    currencySymbol: string;
    dateFormat: string;
    timeFormat: string;
    timezone: string;

    // Tax Settings
    taxEnabled: boolean;
    defaultTaxRate: number;
    taxName: string;
    taxNumber?: string;
    taxInclusive: boolean;
    taxRates: TaxRate[];
    /**
     * When true, DocumentTaxService applies output VAT only for VAT-registered customers.
     * Walk-in (no customer) and non-registered customers → 0 VAT. Default false (BC).
     */
    vatOutputRequiresRegisteredCustomer: boolean;

    // Printing Settings - Receipt
    receiptPrinterEnabled: boolean;
    receiptPrinterName?: string;
    /** FOH guest check / restaurant bill — routed via print bridge X-Printer-Name */
    guestBillPrinterName?: string;
    receiptPaperWidth: number;
    receiptAutoPrint: boolean;
    receiptShowLogo: boolean;
    receiptLogoUrl?: string;
    receiptHeaderText?: string;
    receiptFooterText?: string;
    receiptShowTaxBreakdown: boolean;
    receiptShowQrCode: boolean;

    // Printing Settings - Invoice
    invoicePrinterEnabled: boolean;
    invoicePrinterName?: string;
    invoicePaperSize: string;
    invoiceTemplate: string;
    invoiceShowLogo: boolean;
    invoiceShowPaymentTerms: boolean;
    invoiceDefaultPaymentTerms?: string;

    // POS Session Policy
    posSessionPolicy: PosSessionPolicy;

    // POS Transaction Mode (SAP-style order→payment split)
    posTransactionMode: 'DirectSale' | 'OrderToPayment';

    // Low Stock Alerts
    lowStockAlertsEnabled: boolean;
    lowStockThreshold: number;

    // Multi-Store Warehouse Network (default false — legacy single-store behaviour)
    isMultistoreEnabled: boolean;

    /** ADR-003 Phase 1A — Treasury Document domain (default false) */
    treasuryDocumentEnabled: boolean;

    /** Restaurant module FOH/KOT (default false — retail unchanged) */
    restaurantModeEnabled: boolean;

    /**
     * Restaurant FOH: allow order/KOT when menu remaining is low (default false).
     * Pay still enforces insufficient stock for inventory parents.
     */
    restaurantAllowOversell: boolean;

    /** Sales Targets module (default false — tenants opt in) */
    salesTargetsEnabled: boolean;

    /** Commercial multi-price lists (default false — tenants opt in) */
    multiPriceEnabled: boolean;

    /** Missing alternative-list price: FALLBACK_RETAIL or STRICT */
    multiPriceMissingPolicy: 'FALLBACK_RETAIL' | 'STRICT';

    /**
     * Requisition & approval engine (default false).
     * Requires Multistore; fulfill via existing transfers — not a second stock engine.
     */
    requisitionEngineEnabled: boolean;

    /**
     * Internal disbursement / Store Issue engine (default false).
     * Effective Store Issue access = restaurantModeEnabled OR this flag.
     * Same store_issue documents (5150) — not a second stock engine.
     */
    internalIssueEngineEnabled: boolean;

    /**
     * Inventory history visibility preset (default RETAIL).
     * Masks Movement History / Product History families — one ledger.
     */
    historyProfile: import('../inventory/historyProfileSsot.js').HistoryProfileId;

    /**
     * Optional family list when historyProfile = CUSTOM.
     * Null = preset defaults (CUSTOM → all families).
     */
    historyFamilies: import('../inventory/historyProfileSsot.js').HistoryFamilyId[] | null;

    /**
     * Platform pack stamp from provision (audit). Live engines are individual columns.
     */
    businessPack: import('../capabilities/tenantBusinessPackSsot.js').TenantBusinessPackId;

    /** ADR-005 Kitchen Production Batch cook-to-stock (default false) */
    kitchenProductionEnabled: boolean;

    /** ADR-006 Bad debt write-off (default false — tenants opt in after schema 550) */
    badDebtWriteoffEnabled: boolean;

    /** ADR-004 Phase 2A — Loss & Quarantine disposal documents (default false) */
    lossQuarantineDocumentEnabled: boolean;

    // Transfer workflow policy (Phase E)
    transferPolicyRequireApprovalAll: boolean;
    transferPolicyAllowDirect: boolean;
    transferPolicyValueThreshold: number | null;
    transferPolicyQtyThreshold: number | null;
    transferPolicySpecialStoresRequireApproval: boolean;

    /** Phase 3 — assortment expansion when transferring restricted/hidden products */
    transferAssortmentExpansionPolicy: import('./transferAssortment.js').TransferAssortmentExpansionPolicy;

    /** Phase 9 — nightly move of expired stock to EXPIRED store */
    expiryAutomationEnabled: boolean;

    /** Soft quarantine P4 — auto-dispose aged EXPIRED quarantine (posts P&L). Default off. */
    quarantineAutoDisposeEnabled: boolean;
    /** Days in quarantine before auto-dispose is eligible. Default 30. */
    quarantineAutoDisposeMinAgeDays: number;

    // Audit
    createdAt: string;
    updatedAt: string;
    updatedById?: string;
}

export const OPERATIONAL_SETTING_KEYS = ['isMultistoreEnabled', 'taxInclusive', 'historyProfile', 'historyFamilies'] as const;
export type OperationalSettings = Pick<SystemSettings, (typeof OPERATIONAL_SETTING_KEYS)[number]>;

export const INVENTORY_POLICY_SETTING_KEYS = [
    'isMultistoreEnabled',
    'transferPolicyRequireApprovalAll',
    'transferPolicyAllowDirect',
    'transferPolicyValueThreshold',
    'transferPolicyQtyThreshold',
    'transferPolicySpecialStoresRequireApproval',
    'transferAssortmentExpansionPolicy',
    'expiryAutomationEnabled',
    'quarantineAutoDisposeEnabled',
    'quarantineAutoDisposeMinAgeDays',
] as const;
export type InventoryPolicySettings = Pick<SystemSettings, (typeof INVENTORY_POLICY_SETTING_KEYS)[number]>;

export function pickSettings<K extends keyof SystemSettings>(settings: SystemSettings, keys: readonly K[]): Pick<SystemSettings, K> {
    const picked = {} as Pick<SystemSettings, K>;
    for (const key of keys) picked[key] = settings[key];
    return picked;
}

export interface SystemSettingsDbRow {
    id: string;
    business_name: string;
    currency_code: string;
    currency_symbol: string;
    date_format: string;
    time_format: string;
    timezone: string;
    tax_enabled: boolean;
    default_tax_rate: string;
    tax_name: string;
    tax_number?: string;
    tax_inclusive: boolean;
    tax_rates: TaxRate[];
    vat_output_requires_registered_customer?: boolean;
    receipt_printer_enabled: boolean;
    receipt_printer_name?: string;
    guest_bill_printer_name?: string | null;
    receipt_paper_width: number;
    receipt_auto_print: boolean;
    receipt_show_logo: boolean;
    receipt_logo_url?: string;
    receipt_header_text?: string;
    receipt_footer_text?: string;
    receipt_show_tax_breakdown: boolean;
    receipt_show_qr_code: boolean;
    invoice_printer_enabled: boolean;
    invoice_printer_name?: string;
    invoice_paper_size: string;
    invoice_template: string;
    invoice_show_logo: boolean;
    invoice_show_payment_terms: boolean;
    invoice_default_payment_terms?: string;
    pos_session_policy: string;
    pos_transaction_mode: string;
    low_stock_alerts_enabled: boolean;
    low_stock_threshold: number;
    is_multistore_enabled: boolean;
    treasury_document_enabled?: boolean;
    restaurant_mode_enabled?: boolean;
    restaurant_allow_oversell?: boolean;
    sales_targets_enabled?: boolean;
    multi_price_enabled?: boolean;
    multi_price_missing_policy?: string;
    sales_department_reporting_enabled?: boolean;
    sales_department_station_mapping_enabled?: boolean;
    sales_department_mandatory_attribution?: boolean;
    sales_department_fallback_id?: string | null;
    requisition_engine_enabled?: boolean;
    internal_issue_engine_enabled?: boolean;
    history_profile?: string;
    history_families?: string[] | null;
    business_pack?: string;
    kitchen_production_enabled?: boolean;
    bad_debt_writeoff_enabled?: boolean;
    loss_quarantine_document_enabled?: boolean;
    transfer_policy_require_approval_all: boolean;
    transfer_policy_allow_direct: boolean;
    transfer_policy_value_threshold: string | null;
    transfer_policy_qty_threshold: string | null;
    transfer_policy_special_stores_require_approval: boolean;
    transfer_assortment_expansion_policy: string;
    expiry_automation_enabled: boolean;
    quarantine_auto_dispose_enabled?: boolean;
    quarantine_auto_dispose_min_age_days?: number;
    created_at: string;
    updated_at: string;
    updated_by_id?: string;
}

export interface UpdateSystemSettingsDto {
    businessName?: string;
    currencyCode?: string;
    currencySymbol?: string;
    dateFormat?: string;
    timeFormat?: string;
    timezone?: string;
    taxEnabled?: boolean;
    defaultTaxRate?: number;
    taxName?: string;
    taxNumber?: string;
    taxInclusive?: boolean;
    taxRates?: TaxRate[];
    vatOutputRequiresRegisteredCustomer?: boolean;
    receiptPrinterEnabled?: boolean;
    receiptPrinterName?: string;
    guestBillPrinterName?: string | null;
    receiptPaperWidth?: number;
    receiptAutoPrint?: boolean;
    receiptShowLogo?: boolean;
    receiptLogoUrl?: string;
    receiptHeaderText?: string;
    receiptFooterText?: string;
    receiptShowTaxBreakdown?: boolean;
    receiptShowQrCode?: boolean;
    invoicePrinterEnabled?: boolean;
    invoicePrinterName?: string;
    invoicePaperSize?: string;
    invoiceTemplate?: string;
    invoiceShowLogo?: boolean;
    invoiceShowPaymentTerms?: boolean;
    invoiceDefaultPaymentTerms?: string;
    posSessionPolicy?: PosSessionPolicy;
    posTransactionMode?: 'DirectSale' | 'OrderToPayment';
    lowStockAlertsEnabled?: boolean;
    lowStockThreshold?: number;
    isMultistoreEnabled?: boolean;
    treasuryDocumentEnabled?: boolean;
    restaurantModeEnabled?: boolean;
    restaurantAllowOversell?: boolean;
    salesTargetsEnabled?: boolean;
    multiPriceEnabled?: boolean;
    multiPriceMissingPolicy?: 'FALLBACK_RETAIL' | 'STRICT';
    requisitionEngineEnabled?: boolean;
    internalIssueEngineEnabled?: boolean;
    historyProfile?: import('../inventory/historyProfileSsot.js').HistoryProfileId;
    historyFamilies?: import('../inventory/historyProfileSsot.js').HistoryFamilyId[] | null;
    businessPack?: import('../capabilities/tenantBusinessPackSsot.js').TenantBusinessPackId;
    kitchenProductionEnabled?: boolean;
    badDebtWriteoffEnabled?: boolean;
    lossQuarantineDocumentEnabled?: boolean;
    transferPolicyRequireApprovalAll?: boolean;
    transferPolicyAllowDirect?: boolean;
    transferPolicyValueThreshold?: number | null;
    transferPolicyQtyThreshold?: number | null;
    transferPolicySpecialStoresRequireApproval?: boolean;
    transferAssortmentExpansionPolicy?: import('./transferAssortment.js').TransferAssortmentExpansionPolicy;
    expiryAutomationEnabled?: boolean;
    quarantineAutoDisposeEnabled?: boolean;
    quarantineAutoDisposeMinAgeDays?: number;
    updatedById?: string;
}

export function normalizeSystemSettings(dbRow: SystemSettingsDbRow): SystemSettings {
    return {
        id: dbRow.id,
        businessName: dbRow.business_name,
        currencyCode: dbRow.currency_code,
        currencySymbol: dbRow.currency_symbol,
        dateFormat: dbRow.date_format,
        timeFormat: dbRow.time_format,
        timezone: dbRow.timezone,
        taxEnabled: dbRow.tax_enabled,
        defaultTaxRate: parseFloat(dbRow.default_tax_rate),
        taxName: dbRow.tax_name,
        taxNumber: dbRow.tax_number,
        taxInclusive: dbRow.tax_inclusive,
        taxRates: dbRow.tax_rates || [],
        vatOutputRequiresRegisteredCustomer:
            dbRow.vat_output_requires_registered_customer ?? false,
        receiptPrinterEnabled: dbRow.receipt_printer_enabled,
        receiptPrinterName: dbRow.receipt_printer_name,
        guestBillPrinterName: dbRow.guest_bill_printer_name?.trim() || undefined,
        receiptPaperWidth: dbRow.receipt_paper_width,
        receiptAutoPrint: dbRow.receipt_auto_print,
        receiptShowLogo: dbRow.receipt_show_logo,
        receiptLogoUrl: dbRow.receipt_logo_url,
        receiptHeaderText: dbRow.receipt_header_text,
        receiptFooterText: dbRow.receipt_footer_text,
        receiptShowTaxBreakdown: dbRow.receipt_show_tax_breakdown,
        receiptShowQrCode: dbRow.receipt_show_qr_code,
        invoicePrinterEnabled: dbRow.invoice_printer_enabled,
        invoicePrinterName: dbRow.invoice_printer_name,
        invoicePaperSize: dbRow.invoice_paper_size,
        invoiceTemplate: dbRow.invoice_template,
        invoiceShowLogo: dbRow.invoice_show_logo,
        invoiceShowPaymentTerms: dbRow.invoice_show_payment_terms,
        invoiceDefaultPaymentTerms: dbRow.invoice_default_payment_terms,
        posSessionPolicy: parsePosSessionPolicy(dbRow.pos_session_policy),
        posTransactionMode: (dbRow.pos_transaction_mode || 'DirectSale') as SystemSettings['posTransactionMode'],
        lowStockAlertsEnabled: dbRow.low_stock_alerts_enabled,
        lowStockThreshold: dbRow.low_stock_threshold,
        isMultistoreEnabled: dbRow.is_multistore_enabled ?? false,
        treasuryDocumentEnabled: dbRow.treasury_document_enabled ?? false,
        restaurantModeEnabled: dbRow.restaurant_mode_enabled ?? false,
        restaurantAllowOversell: dbRow.restaurant_allow_oversell ?? false,
        salesTargetsEnabled: dbRow.sales_targets_enabled ?? false,
        multiPriceEnabled: dbRow.multi_price_enabled ?? false,
        multiPriceMissingPolicy:
            dbRow.multi_price_missing_policy === 'STRICT' ? 'STRICT' : 'FALLBACK_RETAIL',
        requisitionEngineEnabled: dbRow.requisition_engine_enabled ?? false,
        internalIssueEngineEnabled: dbRow.internal_issue_engine_enabled ?? false,
        historyProfile: normalizeHistoryProfileId(dbRow.history_profile),
        historyFamilies: normalizeHistoryFamilies(dbRow.history_families),
        businessPack: normalizeTenantBusinessPackId(dbRow.business_pack),
        kitchenProductionEnabled: dbRow.kitchen_production_enabled ?? false,
        badDebtWriteoffEnabled: dbRow.bad_debt_writeoff_enabled ?? false,
        lossQuarantineDocumentEnabled: dbRow.loss_quarantine_document_enabled ?? false,
        transferPolicyRequireApprovalAll: dbRow.transfer_policy_require_approval_all ?? true,
        transferPolicyAllowDirect: dbRow.transfer_policy_allow_direct ?? true,
        transferPolicyValueThreshold:
            dbRow.transfer_policy_value_threshold != null
                ? parseFloat(dbRow.transfer_policy_value_threshold)
                : null,
        transferPolicyQtyThreshold:
            dbRow.transfer_policy_qty_threshold != null
                ? parseFloat(dbRow.transfer_policy_qty_threshold)
                : null,
        transferPolicySpecialStoresRequireApproval:
            dbRow.transfer_policy_special_stores_require_approval ?? true,
        transferAssortmentExpansionPolicy:
            (dbRow.transfer_assortment_expansion_policy as SystemSettings['transferAssortmentExpansionPolicy']) ??
            'PROMPT',
        expiryAutomationEnabled: dbRow.expiry_automation_enabled ?? false,
        quarantineAutoDisposeEnabled: dbRow.quarantine_auto_dispose_enabled ?? false,
        quarantineAutoDisposeMinAgeDays:
            dbRow.quarantine_auto_dispose_min_age_days != null
                ? Number(dbRow.quarantine_auto_dispose_min_age_days)
                : 30,
        createdAt: dbRow.created_at,
        updatedAt: dbRow.updated_at,
        updatedById: dbRow.updated_by_id,
    };
}
