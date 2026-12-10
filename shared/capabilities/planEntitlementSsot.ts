/**
 * Plan entitlement SSOT — single place for invariants shared by server + client.
 * Drift between catalogs, defaults, editor expand, and deny-all marker is forbidden.
 */
import { PLAN_LIMITS, type TenantPlan } from '../types/tenant.js';
import {
  PLAN_FEATURE_CATALOG,
  PLAN_FEATURE_IDS,
  isPlanFeatureId,
  normalizePlanFeatureIds,
  partitionPlanEntitlements,
} from './planFeatureCatalog.js';
import {
  PLAN_REPORT_CATALOG,
  PLAN_REPORT_IDS,
  defaultReportIdsForTier,
  isPlanReportId,
  normalizePlanReportIds,
} from './planReportCatalog.js';
import {
  PLAN_SETTING_IDS,
  RESTAURANT_SETTING_COMPANIONS,
  defaultSettingIdsForTier,
  findHollowModuleSettingViolations,
  isPlanSettingId,
  normalizePlanSettingIds,
  repairHollowModuleSettings,
} from './planSettingCatalog.js';
import { expandPlanModuleCompanions } from './planModuleSurfaceSsot.js';

export const SYSTEM_BASE_TIERS = ['FREE', 'STARTER', 'PROFESSIONAL', 'ENTERPRISE'] as const;
export type SystemBaseTier = (typeof SYSTEM_BASE_TIERS)[number];

/** Stored when reports module is on but zero reports selected (explicit deny-all). */
export const REPORT_NONE_SENTINEL = 'report._none';
/** Stored when zero settings selected (explicit deny-all optional engines). */
export const SETTING_NONE_SENTINEL = 'setting._none';

export function isSystemBaseTier(value: string): value is SystemBaseTier {
  return (SYSTEM_BASE_TIERS as readonly string[]).includes(value);
}

export function asSystemBaseTier(value: string | undefined | null): SystemBaseTier {
  const t = String(value || 'FREE').toUpperCase();
  return isSystemBaseTier(t) ? t : 'FREE';
}

/** True if every PLAN_LIMITS default module id is in PLAN_FEATURE_CATALOG. */
export function assertPlanLimitsClosedUnderCatalog(): string[] {
  const catalog = new Set(PLAN_FEATURE_IDS);
  const missing: string[] = [];
  for (const [tier, cfg] of Object.entries(PLAN_LIMITS)) {
    for (const f of cfg.features) {
      if (!catalog.has(f)) missing.push(`${tier}:${f}`);
    }
  }
  return missing;
}

/** True if report catalog ids are unique and dedicated paths unique (null hub-only paths ignored). */
export function assertReportCatalogUnique(): {
  dupIds: string[];
  dupPaths: string[];
  dupHubKeys: string[];
} {
  const ids = new Set<string>();
  const paths = new Set<string>();
  const hubs = new Set<string>();
  const dupIds: string[] = [];
  const dupPaths: string[] = [];
  const dupHubKeys: string[] = [];
  for (const r of PLAN_REPORT_CATALOG) {
    if (ids.has(r.id)) dupIds.push(r.id);
    ids.add(r.id);
    if (r.path) {
      if (paths.has(r.path)) dupPaths.push(r.path);
      paths.add(r.path);
    }
    if (r.hubKey) {
      if (hubs.has(r.hubKey)) dupHubKeys.push(r.hubKey);
      hubs.add(r.hubKey);
    }
  }
  return { dupIds, dupPaths, dupHubKeys };
}

/**
 * Normalize entitlements for persistence (modules + reports + settings).
 * Enforces: known ids only, pos present, reports parent when reports selected,
 * report._none / setting._none when parent on and zero items selected.
 */
export function normalizeEntitlementsForSave(features: readonly string[]): string[] {
  const inputHadSettingIntent = features.some(
    (f) => f === SETTING_NONE_SENTINEL || String(f).startsWith('setting.'),
  );
  const cleaned = features.filter(
    (f) => f !== REPORT_NONE_SENTINEL && f !== SETTING_NONE_SENTINEL,
  );
  const settingRaw = cleaned.filter((f) => f.startsWith('setting.'));
  const withoutSettings = cleaned.filter((f) => !f.startsWith('setting.'));
  const { modules, reports } = partitionPlanEntitlements(withoutSettings);
  const reportNorm = normalizePlanReportIds(reports);
  const settingNorm = normalizePlanSettingIds(settingRaw);
  let moduleNorm = normalizePlanFeatureIds(modules);
  if (moduleNorm.length === 0) {
    throw new Error('Select at least one module');
  }
  if (!moduleNorm.includes('pos')) moduleNorm = ['pos', ...moduleNorm];
  // Expand companions so assigned modules are fully usable (no hollow entitlements).
  moduleNorm = normalizePlanFeatureIds(expandPlanModuleCompanions(moduleNorm));
  const hasReportsModule =
    moduleNorm.includes('reports') || moduleNorm.includes('basic_reports');
  if (reportNorm.length > 0 && !hasReportsModule) {
    moduleNorm.push('reports');
  }
  const out = [...moduleNorm];
  if (reportNorm.length > 0) out.push(...reportNorm);
  else if (hasReportsModule) out.push(REPORT_NONE_SENTINEL);
  // Restaurant module + setting._none is illegal (hollow module). Refuse the deny-all.
  if (moduleNorm.includes('restaurant') && inputHadSettingIntent && settingNorm.length === 0) {
    throw new Error(
      'Cannot clear all settings while the restaurant module is assigned — remove restaurant first, or keep setting.restaurant',
    );
  }
  // When an explicit setting.* allowlist is saved with restaurant module, keep restaurant
  // Settings toggles entitled (warehouse-only ticks must not hollow the restaurant module).
  if (moduleNorm.includes('restaurant') && settingNorm.length > 0) {
    for (const sid of RESTAURANT_SETTING_COMPANIONS) {
      if (!settingNorm.includes(sid)) settingNorm.push(sid);
    }
  }
  // Settings: only deny-all when caller explicitly cleared settings (had setting.* or setting._none).
  // Modules-only API payloads omit settings → tier defaults via resolveSettingAccess.
  if (settingNorm.length > 0) out.push(...settingNorm);
  else if (inputHadSettingIntent) out.push(SETTING_NONE_SENTINEL);
  const repaired = repairHollowModuleSettings(out);
  const hollow = findHollowModuleSettingViolations(repaired);
  if (hollow.length) {
    throw new Error(`Hollow plan module settings: ${hollow.join('; ')}`);
  }
  return repaired;
}

/**
 * Editor expand: strip deny-all markers; if reports/settings have no explicit rows,
 * show tier defaults so Save does not accidentally wipe defaults.
 */
export function entitlementsForEditor(
  ents: readonly string[],
  baseTier: string,
): string[] {
  const tier = asSystemBaseTier(baseTier);
  const explicitReportNone = ents.includes(REPORT_NONE_SENTINEL);
  const explicitSettingNone = ents.includes(SETTING_NONE_SENTINEL);
  let cleaned = ents.filter((e) => e !== REPORT_NONE_SENTINEL && e !== SETTING_NONE_SENTINEL);
  const hasExplicitReports = cleaned.some((e) => e.startsWith('report.'));
  if (
    !explicitReportNone &&
    !hasExplicitReports &&
    (cleaned.includes('reports') || cleaned.includes('basic_reports'))
  ) {
    cleaned = [...cleaned, ...defaultReportIdsForTier(tier)];
  }
  const hasExplicitSettings = cleaned.some((e) => e.startsWith('setting.'));
  if (!explicitSettingNone && !hasExplicitSettings) {
    cleaned = [...cleaned, ...defaultSettingIdsForTier(tier)];
  }
  return cleaned;
}

/** Reject unknown entitlement ids (except deny-all sentinels). */
export function findUnknownEntitlements(features: readonly string[]): string[] {
  const unknown: string[] = [];
  for (const raw of features) {
    const id = String(raw ?? '').trim();
    if (!id || id === REPORT_NONE_SENTINEL || id === SETTING_NONE_SENTINEL) continue;
    if (id.startsWith('report.')) {
      if (!isPlanReportId(id)) unknown.push(id);
    } else if (id.startsWith('setting.')) {
      if (!isPlanSettingId(id)) unknown.push(id);
    } else if (!isPlanFeatureId(id)) {
      unknown.push(id);
    }
  }
  return unknown;
}

export function planSsotFingerprint(): {
  moduleCount: number;
  reportCount: number;
  settingCount: number;
  limitsClosed: boolean;
  reportUnique: boolean;
} {
  const missing = assertPlanLimitsClosedUnderCatalog();
  const { dupIds, dupPaths, dupHubKeys } = assertReportCatalogUnique();
  return {
    moduleCount: PLAN_FEATURE_CATALOG.length,
    reportCount: PLAN_REPORT_IDS.length,
    settingCount: PLAN_SETTING_IDS.length,
    limitsClosed: missing.length === 0,
    reportUnique: dupIds.length === 0 && dupPaths.length === 0 && dupHubKeys.length === 0,
  };
}

/**
 * Module access from a planFeatures array — single client/server semantics.
 * Fail-closed: missing/empty list denies (never “allow all”).
 *
 * Report suite parent: route/API gates use id `reports`. Catalog also has
 * `basic_reports` (FREE). Either parent unlocks `reports` checks so FREE is
 * not a hollow module. Individual report.* rows still apply via ReportFeatureGate.
 */
export function planFeaturesAllowModule(
  features: readonly string[] | null | undefined,
  feature: string,
): boolean {
  if (!feature || !Array.isArray(features) || features.length === 0) return false;
  if (features.includes(feature)) return true;
  if (feature === 'reports' && features.includes('basic_reports')) return true;
  return false;
}

/** Display hint only: lowest SYSTEM base tier whose PLAN_LIMITS default includes the module. */
export function minimumDefaultTierForFeature(feature: string): SystemBaseTier | null {
  for (const tier of SYSTEM_BASE_TIERS) {
    if (PLAN_LIMITS[tier].features.includes(feature)) return tier;
  }
  return null;
}

/** @deprecated TenantPlan union — prefer string slug + asSystemBaseTier for limits. */
export type { TenantPlan };
