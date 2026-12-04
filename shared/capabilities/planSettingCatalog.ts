/**
 * Plan setting entitlements — which Settings → Optional modules / engines a plan unlocks.
 *
 * Reuses TENANT_CAPABILITY_CATALOG (no duplicate definitions).
 * Entitlement id: setting.<capabilityId>
 * Pattern: same as report.* item entitlements under a parent module.
 */

import {
  TENANT_CAPABILITY_CATALOG,
  type TenantCapabilityDef,
  type TenantCapabilityId,
} from './tenantCapabilityCatalog.js';

export const PLAN_SETTING_PREFIX = 'setting.' as const;

export interface PlanSettingDef {
  id: string;
  capabilityId: TenantCapabilityId | string;
  label: string;
  description: string;
  group: TenantCapabilityDef['group'];
  /** Capability must be live to toggle in Settings */
  lifecycle: TenantCapabilityDef['lifecycle'];
}

export const PLAN_SETTING_CATALOG: readonly PlanSettingDef[] = TENANT_CAPABILITY_CATALOG.filter(
  (c) => c.settingsPanel === 'optional_modules' || c.settingsPanel === 'warehouse',
).map((c) => ({
  id: `${PLAN_SETTING_PREFIX}${c.id}`,
  capabilityId: c.id,
  label: c.label,
  description: c.description,
  group: c.group,
  lifecycle: c.lifecycle,
}));

export const PLAN_SETTING_IDS = PLAN_SETTING_CATALOG.map((s) => s.id) as readonly string[];

const BY_ID = new Map(PLAN_SETTING_CATALOG.map((s) => [s.id, s]));
const BY_CAP = new Map(PLAN_SETTING_CATALOG.map((s) => [s.capabilityId, s]));

export function isPlanSettingId(value: unknown): value is string {
  return typeof value === 'string' && BY_ID.has(value);
}

export function getPlanSetting(id: string): PlanSettingDef | undefined {
  return BY_ID.get(id);
}

export function getPlanSettingByCapability(capabilityId: string): PlanSettingDef | undefined {
  return BY_CAP.get(capabilityId);
}

export function normalizePlanSettingIds(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    const id = String(raw ?? '').trim();
    if (!id || !BY_ID.has(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * Default settings unlocked when a plan has no explicit setting.* rows.
 * FREE: none (optional engines off by default).
 * STARTER+: sales_targets optional; PROFESSIONAL+: restaurant-related available to toggle.
 */
export function defaultSettingIdsForTier(
  tier: 'FREE' | 'STARTER' | 'PROFESSIONAL' | 'ENTERPRISE',
): string[] {
  const all = PLAN_SETTING_CATALOG.filter((s) => s.lifecycle === 'live').map((s) => s.id);
  if (tier === 'FREE') return [];
  if (tier === 'STARTER') {
    return all.filter((id) =>
      ['setting.sales_targets', 'setting.loss_quarantine', 'setting.internal_issue'].includes(id),
    );
  }
  // PROFESSIONAL / ENTERPRISE: all live settings available to tenant admins
  return all;
}

export function resolveSettingAccess(
  entitlements: readonly string[],
  capabilityId: string,
  baseTier: 'FREE' | 'STARTER' | 'PROFESSIONAL' | 'ENTERPRISE' = 'FREE',
): boolean {
  const def = BY_CAP.get(capabilityId);
  if (!def) return false;
  const ents = entitlements.map((e) => String(e));
  if (ents.includes('setting._none')) return false;
  if (ents.includes(def.id)) return true;
  const explicit = ents.filter((e) => e.startsWith(PLAN_SETTING_PREFIX) && e !== 'setting._none');
  if (explicit.length > 0) return false;
  // No explicit setting.* rows → tier defaults (same pattern as reports)
  return defaultSettingIdsForTier(baseTier).includes(def.id);
}
