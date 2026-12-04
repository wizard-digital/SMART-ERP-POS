/**
 * Platform business packs — L2/L3 defaults for new tenants.
 *
 * Plan features (L1) still gate APIs. Packs only set system_settings defaults
 * that remain overridable in Settings after provision.
 */

import type { HistoryProfileId } from '../inventory/historyProfileSsot.js';

export const TENANT_BUSINESS_PACK_IDS = [
  'RETAIL_POS',
  'RESTAURANT',
  'INVENTORY_DISTRIBUTION',
] as const;

export type TenantBusinessPackId = (typeof TENANT_BUSINESS_PACK_IDS)[number];

export const DEFAULT_TENANT_BUSINESS_PACK: TenantBusinessPackId = 'RETAIL_POS';

/** Settings patch applied at provision (and readable for UI previews). */
export interface TenantBusinessPackSettings {
  isMultistoreEnabled: boolean;
  requisitionEngineEnabled: boolean;
  internalIssueEngineEnabled: boolean;
  restaurantModeEnabled: boolean;
  kitchenProductionEnabled: boolean;
  restaurantAllowOversell: boolean;
  historyProfile: HistoryProfileId;
  historyFamilies: null;
}

export interface TenantBusinessPackDef {
  id: TenantBusinessPackId;
  label: string;
  description: string;
  /** Plan L1 features the pack needs to be useful (enforced at provision). */
  requiredPlanFeatures: readonly string[];
  /** Hint shown in platform UI (not enforced). */
  recommendedPlan: 'FREE' | 'STARTER' | 'PROFESSIONAL' | 'ENTERPRISE';
  settings: TenantBusinessPackSettings;
}

export const TENANT_BUSINESS_PACK_CATALOG: readonly TenantBusinessPackDef[] = [
  {
    id: 'RETAIL_POS',
    label: 'Retail POS',
    description:
      'Sell at the counter. Multistore, requisitions, and restaurant stay off until you enable them.',
    requiredPlanFeatures: ['pos'],
    recommendedPlan: 'FREE',
    settings: {
      isMultistoreEnabled: false,
      requisitionEngineEnabled: false,
      internalIssueEngineEnabled: false,
      restaurantModeEnabled: false,
      kitchenProductionEnabled: false,
      restaurantAllowOversell: false,
      historyProfile: 'RETAIL',
      historyFamilies: null,
    },
  },
  {
    id: 'RESTAURANT',
    label: 'Restaurant',
    description:
      'Tables, KOT, and Store Issue via Restaurant mode. History includes kitchen disbursements.',
    requiredPlanFeatures: ['pos', 'restaurant', 'inventory'],
    recommendedPlan: 'PROFESSIONAL',
    settings: {
      isMultistoreEnabled: false,
      requisitionEngineEnabled: false,
      internalIssueEngineEnabled: false,
      restaurantModeEnabled: true,
      kitchenProductionEnabled: false,
      restaurantAllowOversell: false,
      historyProfile: 'RESTAURANT',
      historyFamilies: null,
    },
  },
  {
    id: 'INVENTORY_DISTRIBUTION',
    label: 'Inventory distribution',
    description:
      'Multistore + requisitions + internal disbursement. Sale history hidden. No restaurant.',
    requiredPlanFeatures: ['inventory', 'distribution', 'suppliers'],
    recommendedPlan: 'PROFESSIONAL',
    settings: {
      isMultistoreEnabled: true,
      requisitionEngineEnabled: true,
      internalIssueEngineEnabled: true,
      restaurantModeEnabled: false,
      kitchenProductionEnabled: false,
      restaurantAllowOversell: false,
      historyProfile: 'DISTRIBUTION',
      historyFamilies: null,
    },
  },
] as const;

const BY_ID: ReadonlyMap<string, TenantBusinessPackDef> = new Map(
  TENANT_BUSINESS_PACK_CATALOG.map((p) => [p.id, p]),
);

export function isTenantBusinessPackId(value: unknown): value is TenantBusinessPackId {
  return typeof value === 'string' && (TENANT_BUSINESS_PACK_IDS as readonly string[]).includes(value);
}

export function normalizeTenantBusinessPackId(value: unknown): TenantBusinessPackId {
  return isTenantBusinessPackId(value) ? value : DEFAULT_TENANT_BUSINESS_PACK;
}

export function getTenantBusinessPack(id: string): TenantBusinessPackDef | undefined {
  return BY_ID.get(id);
}

export function resolveTenantBusinessPack(
  id: unknown,
): TenantBusinessPackDef {
  return BY_ID.get(normalizeTenantBusinessPackId(id))!;
}

/**
 * Fail closed when the chosen plan cannot support required pack features.
 */
export function assertBusinessPackAllowedForPlan(
  packId: TenantBusinessPackId | string,
  planFeatures: readonly string[],
): void {
  const pack = resolveTenantBusinessPack(packId);
  const featureSet = new Set(planFeatures);
  const missing = pack.requiredPlanFeatures.filter((f) => !featureSet.has(f));
  if (missing.length > 0) {
    throw new Error(
      `Business pack "${pack.label}" requires plan features: ${missing.join(', ')}. ` +
        `Choose a higher plan or a different pack.`,
    );
  }
}
