/**
 * Tenant history profile SSOT — mask which movement / product-history families
 * appear in UI (and optional API filters). One stock_movements ledger; no
 * parallel history engine.
 *
 * Default RETAIL keeps existing tenants unchanged (Sale visible).
 * DISTRIBUTION hides Sale/customer return; enables disbursement (GOODS_ISSUE).
 */

export const HISTORY_PROFILE_IDS = [
  'RETAIL',
  'DISTRIBUTION',
  'RESTAURANT',
  'CUSTOM',
] as const;

export type HistoryProfileId = (typeof HISTORY_PROFILE_IDS)[number];

export const DEFAULT_HISTORY_PROFILE: HistoryProfileId = 'RETAIL';

export const HISTORY_FAMILY_IDS = [
  'purchases',
  'transfers',
  'disbursements',
  'damage_expiry',
  'adjustments',
  'supplier_returns',
  'sales',
] as const;

export type HistoryFamilyId = (typeof HISTORY_FAMILY_IDS)[number];

export interface HistoryFamilyDef {
  id: HistoryFamilyId;
  label: string;
  description: string;
  /** Existing stock_movements.movement_type values */
  movementTypes: readonly string[];
  /** Product history filter types (includes GR/SALE aggregates) */
  productHistoryTypes: readonly string[];
}

export const HISTORY_FAMILY_CATALOG: readonly HistoryFamilyDef[] = [
  {
    id: 'purchases',
    label: 'Purchases / receipts',
    description: 'Goods receipts from suppliers',
    movementTypes: ['GOODS_RECEIPT'],
    productHistoryTypes: ['GOODS_RECEIPT'],
  },
  {
    id: 'transfers',
    label: 'Transfers',
    description: 'Inter-store transfer in/out',
    movementTypes: ['TRANSFER_IN', 'TRANSFER_OUT'],
    productHistoryTypes: ['TRANSFER_IN', 'TRANSFER_OUT'],
  },
  {
    id: 'disbursements',
    label: 'Disbursements (internal use)',
    description: 'Store Issue to expense (5150) and reversals',
    movementTypes: ['GOODS_ISSUE', 'GOODS_ISSUE_REVERSAL'],
    productHistoryTypes: ['GOODS_ISSUE', 'GOODS_ISSUE_REVERSAL'],
  },
  {
    id: 'damage_expiry',
    label: 'Damage / expiry / quarantine',
    description: 'Loss, expiry, and quarantine-related moves',
    movementTypes: ['DAMAGE', 'EXPIRY'],
    productHistoryTypes: ['DAMAGE', 'EXPIRY'],
  },
  {
    id: 'adjustments',
    label: 'Adjustments',
    description: 'Manual stock adjustments and opening balance',
    movementTypes: ['ADJUSTMENT_IN', 'ADJUSTMENT_OUT', 'OPENING_BALANCE'],
    productHistoryTypes: ['ADJUSTMENT_IN', 'ADJUSTMENT_OUT', 'OPENING_BALANCE'],
  },
  {
    id: 'supplier_returns',
    label: 'Supplier returns',
    description: 'Stock returned to suppliers',
    movementTypes: ['SUPPLIER_RETURN'],
    productHistoryTypes: ['SUPPLIER_RETURN'],
  },
  {
    id: 'sales',
    label: 'Sales / customer returns',
    description: 'POS/sale consume and customer returns',
    movementTypes: ['SALE', 'RETURN'],
    productHistoryTypes: ['SALE', 'RETURN'],
  },
] as const;

const FAMILY_BY_ID: ReadonlyMap<HistoryFamilyId, HistoryFamilyDef> = new Map(
  HISTORY_FAMILY_CATALOG.map((f) => [f.id, f]),
);

/** Preset → families ON. CUSTOM defaults to all until overrides are supplied. */
export const HISTORY_PROFILE_PRESETS: Record<HistoryProfileId, readonly HistoryFamilyId[]> = {
  RETAIL: [
    'purchases',
    'transfers',
    'adjustments',
    'damage_expiry',
    'supplier_returns',
    'sales',
    // disbursements optional for retail — ON so Store Issue still visible when used
    'disbursements',
  ],
  DISTRIBUTION: [
    'purchases',
    'transfers',
    'disbursements',
    'damage_expiry',
    'adjustments',
    'supplier_returns',
    // sales OFF
  ],
  RESTAURANT: [
    'purchases',
    'transfers',
    'disbursements',
    'damage_expiry',
    'adjustments',
    'supplier_returns',
    'sales',
  ],
  CUSTOM: [...HISTORY_FAMILY_IDS],
};

export const HISTORY_PROFILE_LABELS: Record<HistoryProfileId, string> = {
  RETAIL: 'Retail + warehouse',
  DISTRIBUTION: 'Distribution / internal use',
  RESTAURANT: 'Restaurant',
  CUSTOM: 'Custom',
};

export function isHistoryProfileId(value: unknown): value is HistoryProfileId {
  return typeof value === 'string' && (HISTORY_PROFILE_IDS as readonly string[]).includes(value);
}

export function normalizeHistoryProfileId(value: unknown): HistoryProfileId {
  return isHistoryProfileId(value) ? value : DEFAULT_HISTORY_PROFILE;
}

export function normalizeHistoryFamilies(
  value: unknown,
): HistoryFamilyId[] | null {
  if (!Array.isArray(value)) return null;
  const out: HistoryFamilyId[] = [];
  for (const raw of value) {
    if (typeof raw === 'string' && (HISTORY_FAMILY_IDS as readonly string[]).includes(raw)) {
      out.push(raw as HistoryFamilyId);
    }
  }
  return out.length ? out : null;
}

export function resolveHistoryFamilies(
  profile: HistoryProfileId | string | null | undefined,
  customFamilies?: readonly HistoryFamilyId[] | null,
): HistoryFamilyId[] {
  const id = normalizeHistoryProfileId(profile);
  if (id === 'CUSTOM' && customFamilies && customFamilies.length > 0) {
    return [...customFamilies];
  }
  return [...HISTORY_PROFILE_PRESETS[id]];
}

export interface ResolvedHistoryProfile {
  profile: HistoryProfileId;
  families: HistoryFamilyId[];
  movementTypes: string[];
  productHistoryTypes: string[];
  salesVisible: boolean;
  disbursementsVisible: boolean;
}

export function resolveHistoryProfile(
  profile: HistoryProfileId | string | null | undefined,
  customFamilies?: readonly HistoryFamilyId[] | null,
): ResolvedHistoryProfile {
  const id = normalizeHistoryProfileId(profile);
  const families = resolveHistoryFamilies(id, customFamilies);
  const movementTypes = new Set<string>();
  const productHistoryTypes = new Set<string>();
  for (const famId of families) {
    const def = FAMILY_BY_ID.get(famId);
    if (!def) continue;
    for (const t of def.movementTypes) movementTypes.add(t);
    for (const t of def.productHistoryTypes) productHistoryTypes.add(t);
  }
  return {
    profile: id,
    families,
    movementTypes: [...movementTypes],
    productHistoryTypes: [...productHistoryTypes],
    salesVisible: families.includes('sales'),
    disbursementsVisible: families.includes('disbursements'),
  };
}

/** Filter a movement-type option list by the resolved profile. */
export function filterMovementTypesByProfile<T extends string>(
  allTypes: readonly T[],
  resolved: ResolvedHistoryProfile,
): T[] {
  const allow = new Set(resolved.movementTypes);
  return allTypes.filter((t) => allow.has(t));
}

/** True when a product-history type is visible for the profile. */
export function isProductHistoryTypeVisible(
  type: string,
  resolved: ResolvedHistoryProfile,
): boolean {
  return resolved.productHistoryTypes.includes(type);
}
