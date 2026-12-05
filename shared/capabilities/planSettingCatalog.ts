/**
 * Plan setting entitlements — which Settings → Optional modules / engines a plan unlocks.
 *
 * Reuses TENANT_CAPABILITY_CATALOG (no duplicate definitions).
 * Entitlement id: setting.<capabilityId>
 * Pattern: same as report.* item entitlements under a parent module.
 */

import {
  TENANT_CAPABILITY_CATALOG,
  getTenantCapability,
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
 * Settings that MUST travel with the restaurant plan module.
 * Warehouse-only setting.* allowlists must never hollow Restaurant.
 */
export const RESTAURANT_SETTING_COMPANIONS = [
  'setting.restaurant',
  'setting.kitchen_production',
  'setting.restaurant_allow_oversell',
] as const;

const SETTING_NONE = 'setting._none';

/** Violations where restaurant module ↔ setting.* are inconsistent (hollow or orphan). */
export function findHollowModuleSettingViolations(
  entitlements: readonly string[],
): string[] {
  const ents = entitlements.map((e) => String(e));
  const violations: string[] = [];
  const hasModule = ents.includes('restaurant');
  const orphanSettings = RESTAURANT_SETTING_COMPANIONS.filter((sid) => ents.includes(sid));
  if (!hasModule && orphanSettings.length > 0) {
    violations.push(
      `restaurant settings without restaurant module: ${orphanSettings.join(', ')}`,
    );
    return violations;
  }
  if (!hasModule) return violations;
  if (ents.includes(SETTING_NONE)) {
    violations.push('restaurant module cannot coexist with setting._none');
  }
  const explicit = ents.filter(
    (e) => e.startsWith(PLAN_SETTING_PREFIX) && e !== SETTING_NONE,
  );
  if (explicit.length > 0) {
    for (const sid of RESTAURANT_SETTING_COMPANIONS) {
      if (!ents.includes(sid)) {
        violations.push(`restaurant module requires ${sid} when setting.* allowlist is present`);
      }
    }
  }
  return violations;
}

/**
 * Repair stored/cached entitlements so restaurant module ↔ settings stay consistent.
 * - No restaurant module → strip restaurant setting.* (no orphan toggles on custom plans)
 * - Restaurant module + setting._none → drop deny-all (tier defaults)
 * - Restaurant module + any setting.* allowlist → inject restaurant companions
 */
export function repairHollowModuleSettings(entitlements: readonly string[]): string[] {
  const out = entitlements.map((e) => String(e)).filter(Boolean);
  const restaurantCompanions = new Set<string>(RESTAURANT_SETTING_COMPANIONS);
  if (!out.includes('restaurant')) {
    return out.filter((e) => !restaurantCompanions.has(e));
  }
  // setting._none + restaurant is illegal — drop deny-all so tier defaults apply
  const withoutNone = out.filter((e) => e !== SETTING_NONE);
  const hasExplicit = withoutNone.some((e) => e.startsWith(PLAN_SETTING_PREFIX));
  if (!hasExplicit) return withoutNone;
  const set = new Set(withoutNone);
  for (const sid of RESTAURANT_SETTING_COMPANIONS) set.add(sid);
  return [...set];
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
  const setting = BY_CAP.get(capabilityId);
  if (!setting) return false;
  const cap = getTenantCapability(capabilityId);
  // Always evaluate against repaired entitlements — stale hollow rows cannot deny access.
  const ents = repairHollowModuleSettings(entitlements);
  // Plan module feature unlocks the matching Settings capability (no hollow restaurant module).
  if (cap?.kind === 'module' && ents.includes(capabilityId)) return true;
  // Child engines unlock when every required parent is plan-entitled (module or setting.*).
  if (cap && cap.requires.length > 0) {
    const parentsOk = cap.requires.every((reqId) => {
      const parent = getTenantCapability(reqId);
      if (!parent) return false;
      if (ents.includes(`${PLAN_SETTING_PREFIX}${reqId}`)) return true;
      if (parent.kind === 'module' && ents.includes(reqId)) return true;
      return false;
    });
    if (parentsOk) return true;
  }
  // True deny-all only when still present after repair (no restaurant module case).
  if (ents.includes(SETTING_NONE)) return false;
  if (ents.includes(setting.id)) return true;
  const explicit = ents.filter(
    (e) => e.startsWith(PLAN_SETTING_PREFIX) && e !== SETTING_NONE,
  );
  if (explicit.length > 0) return false;
  // No explicit setting.* rows → tier defaults (same pattern as reports)
  return defaultSettingIdsForTier(baseTier).includes(setting.id);
}
