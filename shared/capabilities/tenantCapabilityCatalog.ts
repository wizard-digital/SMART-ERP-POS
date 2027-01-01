/**
 * Tenant capability catalog — SSOT for modules & engines.
 *
 * Layer model (expert ERP pattern):
 *   L1 planFeatures (billing) → L2/L3 toggles here → UI + API gates
 *
 * Live engines map 1:1 to existing system_settings columns.
 * Planned engines have settingsKey=null until a later phase adds the column.
 * Do not invent parallel stock movers here — engines gate existing workflows.
 */

export type TenantCapabilityKind = 'module' | 'engine';

export type TenantCapabilityLifecycle = 'live' | 'planned';

export type TenantCapabilityGroup =
  | 'inventory'
  | 'restaurant'
  | 'sales'
  | 'finance'
  | 'treasury';

/**
 * CamelCase keys on SystemSettings / UpdateSystemSettingsDto that back live flags.
 * Keep this union in sync with shared/types/systemSettings.ts — catalog tests lock it.
 */
export type TenantCapabilitySettingsKey =
  | 'isMultistoreEnabled'
  | 'requisitionEngineEnabled'
  | 'internalIssueEngineEnabled'
  | 'restaurantModeEnabled'
  | 'restaurantAllowOversell'
  | 'kitchenProductionEnabled'
  | 'salesTargetsEnabled'
  | 'multiPriceEnabled'
  | 'treasuryDocumentEnabled'
  | 'badDebtWriteoffEnabled'
  | 'lossQuarantineDocumentEnabled';

export interface TenantCapabilityDef {
  /** Stable id — used in resolve maps, deps, and UI data attributes */
  id: string;
  kind: TenantCapabilityKind;
  group: TenantCapabilityGroup;
  label: string;
  description: string;
  lifecycle: TenantCapabilityLifecycle;
  /**
   * Existing system_settings field. Null = planned (no column / no toggle write yet).
   */
  settingsKey: TenantCapabilitySettingsKey | null;
  /** Capability ids that must be enabled first */
  requires: readonly string[];
  /** When turning this OFF, also force these ids OFF in the same patch */
  disablesWhenOff: readonly string[];
  /** Optional DOM hook for evidence / E2E (live toggles only) */
  toggleDataAttr?: string;
  /**
   * When true, render under Settings → Optional modules catalog panel.
   * Multistore stays in the warehouse section to avoid duplicate toggles.
   */
  settingsPanel: 'optional_modules' | 'warehouse' | 'none';
}

/**
 * Canonical catalog. Order = display order within each panel.
 * Store Issue access = restaurant OR internal_issue (OR — restaurant tenants unchanged).
 */
export const TENANT_CAPABILITY_CATALOG: readonly TenantCapabilityDef[] = [
  {
    id: 'multistore',
    kind: 'engine',
    group: 'inventory',
    label: 'Multistore warehouse network',
    description:
      'Multiple store locations, inter-store transfers, and store-scoped stock. Foundation for department custody and requisitions.',
    lifecycle: 'live',
    settingsKey: 'isMultistoreEnabled',
    requires: [],
    disablesWhenOff: ['requisition'],
    settingsPanel: 'warehouse',
  },
  {
    id: 'requisition',
    kind: 'engine',
    group: 'inventory',
    label: 'Requisition & approval engine',
    description:
      'Request → approve → fulfill via existing Multistore transfers (Available at Main, requested vs approved). Not a second stock engine.',
    lifecycle: 'live',
    settingsKey: 'requisitionEngineEnabled',
    requires: ['multistore'],
    disablesWhenOff: [],
    toggleDataAttr: 'data-requisition-engine-enabled-toggle',
    settingsPanel: 'optional_modules',
  },
  {
    id: 'internal_issue',
    kind: 'engine',
    group: 'inventory',
    label: 'Internal disbursement (Store Issue)',
    description:
      'Consume stock to expense (5150) from a store — department disburse after custody. Works without Restaurant; restaurant tenants keep Store Issue via Restaurant mode.',
    lifecycle: 'live',
    settingsKey: 'internalIssueEngineEnabled',
    requires: [],
    disablesWhenOff: [],
    toggleDataAttr: 'data-internal-issue-engine-enabled-toggle',
    settingsPanel: 'optional_modules',
  },
  {
    id: 'loss_quarantine',
    kind: 'engine',
    group: 'inventory',
    label: 'Loss & quarantine documents',
    description:
      'Quarantine / disposal documents for damaged or expired stock. Leave off until the tenant is ready.',
    lifecycle: 'live',
    settingsKey: 'lossQuarantineDocumentEnabled',
    requires: [],
    disablesWhenOff: [],
    settingsPanel: 'optional_modules',
  },
  {
    id: 'treasury_documents',
    kind: 'engine',
    group: 'treasury',
    label: 'Treasury documents',
    description:
      'Authorize cash and bank liquidity movements through treasury documents. Existing cash workflows stay available until you switch over.',
    lifecycle: 'live',
    settingsKey: 'treasuryDocumentEnabled',
    requires: [],
    disablesWhenOff: [],
    toggleDataAttr: undefined,
    settingsPanel: 'optional_modules',
  },
  {
    id: 'restaurant',
    kind: 'module',
    group: 'restaurant',
    label: 'Restaurant module',
    description:
      'Tables, kitchen tickets (KOT), Kitchen Display, and restaurant POS. Pure retail or inventory-only tenants leave this off.',
    lifecycle: 'live',
    settingsKey: 'restaurantModeEnabled',
    requires: [],
    disablesWhenOff: ['kitchen_production', 'restaurant_allow_oversell'],
    settingsPanel: 'optional_modules',
  },
  {
    id: 'restaurant_allow_oversell',
    kind: 'engine',
    group: 'restaurant',
    label: 'Restaurant: allow order when stock is low',
    description:
      'When off (default), stewards are warned before KOT if inventory items are short — payment still rejects insufficient stock. Requires Restaurant module.',
    lifecycle: 'live',
    settingsKey: 'restaurantAllowOversell',
    requires: ['restaurant'],
    disablesWhenOff: [],
    toggleDataAttr: 'data-restaurant-allow-oversell-toggle',
    settingsPanel: 'optional_modules',
  },
  {
    id: 'kitchen_production',
    kind: 'engine',
    group: 'restaurant',
    label: 'Kitchen production',
    description:
      'Cook-to-stock prep batches under Restaurant mode. Requires Restaurant module. Does not replace cook-to-order at payment.',
    lifecycle: 'live',
    settingsKey: 'kitchenProductionEnabled',
    requires: ['restaurant'],
    disablesWhenOff: [],
    settingsPanel: 'optional_modules',
  },
  {
    id: 'sales_targets',
    kind: 'engine',
    group: 'sales',
    label: 'Sales targets',
    description:
      'Individual cashier revenue targets with Target / Achieved / Remaining on Sales. Leave off if unused — nav, KPI strip, and APIs stay hidden.',
    lifecycle: 'live',
    settingsKey: 'salesTargetsEnabled',
    requires: [],
    disablesWhenOff: [],
    toggleDataAttr: 'data-sales-targets-enabled-toggle',
    settingsPanel: 'optional_modules',
  },
  {
    id: 'multi_price',
    kind: 'engine',
    group: 'sales',
    label: 'Multi-price lists',
    description:
      'Independent Wholesale, Distributor, and extra selling prices. Retail stays the catalog selling price. Leave off to keep current customer-group discounts.',
    lifecycle: 'live',
    settingsKey: 'multiPriceEnabled',
    requires: [],
    disablesWhenOff: [],
    toggleDataAttr: 'data-multi-price-enabled-toggle',
    settingsPanel: 'optional_modules',
  },
  {
    id: 'bad_debt_writeoff',
    kind: 'engine',
    group: 'finance',
    label: 'Bad debt write-off',
    description:
      'Uncollectible AR posts as Bad Debt Expense (5210) and clears AR (1200). Use Accounting → Bad Debt Write-off after enabling.',
    lifecycle: 'live',
    settingsKey: 'badDebtWriteoffEnabled',
    requires: [],
    disablesWhenOff: [],
    toggleDataAttr: 'data-bad-debt-writeoff-enabled-toggle',
    settingsPanel: 'optional_modules',
  },
] as const;

export type TenantCapabilityId = (typeof TENANT_CAPABILITY_CATALOG)[number]['id'];

const BY_ID: ReadonlyMap<string, TenantCapabilityDef> = new Map(
  TENANT_CAPABILITY_CATALOG.map((c) => [c.id, c]),
);

export function getTenantCapability(id: string): TenantCapabilityDef | undefined {
  return BY_ID.get(id);
}

export function listTenantCapabilities(filter?: {
  settingsPanel?: TenantCapabilityDef['settingsPanel'];
  lifecycle?: TenantCapabilityLifecycle;
  group?: TenantCapabilityGroup;
}): TenantCapabilityDef[] {
  return TENANT_CAPABILITY_CATALOG.filter((c) => {
    if (filter?.settingsPanel && c.settingsPanel !== filter.settingsPanel) return false;
    if (filter?.lifecycle && c.lifecycle !== filter.lifecycle) return false;
    if (filter?.group && c.group !== filter.group) return false;
    return true;
  });
}

/** Live catalog rows that write system_settings (for drift tests). */
export function liveCapabilitySettingsKeys(): TenantCapabilitySettingsKey[] {
  const keys: TenantCapabilitySettingsKey[] = [];
  for (const c of TENANT_CAPABILITY_CATALOG) {
    if (c.lifecycle === 'live' && c.settingsKey) keys.push(c.settingsKey);
  }
  return keys;
}
