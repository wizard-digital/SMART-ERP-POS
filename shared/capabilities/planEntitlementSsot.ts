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

export const SYSTEM_BASE_TIERS = ['FREE', 'STARTER', 'PROFESSIONAL', 'ENTERPRISE'] as const;
export type SystemBaseTier = (typeof SYSTEM_BASE_TIERS)[number];

/** Stored when reports module is on but zero reports selected (explicit deny-all). */
export const REPORT_NONE_SENTINEL = 'report._none';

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

/** True if report catalog ids are unique and paths unique. */
export function assertReportCatalogUnique(): { dupIds: string[]; dupPaths: string[] } {
  const ids = new Set<string>();
  const paths = new Set<string>();
  const dupIds: string[] = [];
  const dupPaths: string[] = [];
  for (const r of PLAN_REPORT_CATALOG) {
    if (ids.has(r.id)) dupIds.push(r.id);
    ids.add(r.id);
    if (paths.has(r.path)) dupPaths.push(r.path);
    paths.add(r.path);
  }
  return { dupIds, dupPaths };
}

/**
 * Normalize entitlements for persistence (modules + reports).
 * Enforces: known ids only, pos present, reports parent when reports selected,
 * report._none when reports module on and zero reports.
 */
export function normalizeEntitlementsForSave(features: readonly string[]): string[] {
  const cleaned = features.filter((f) => f !== REPORT_NONE_SENTINEL);
  const { modules, reports } = partitionPlanEntitlements(cleaned);
  const reportNorm = normalizePlanReportIds(reports);
  let moduleNorm = normalizePlanFeatureIds(modules);
  if (moduleNorm.length === 0) {
    throw new Error('Select at least one module');
  }
  if (!moduleNorm.includes('pos')) moduleNorm = ['pos', ...moduleNorm];
  const hasReportsModule =
    moduleNorm.includes('reports') || moduleNorm.includes('basic_reports');
  if (reportNorm.length > 0 && !hasReportsModule) {
    moduleNorm.push('reports');
  }
  return [
    ...moduleNorm,
    ...(reportNorm.length > 0 ? reportNorm : hasReportsModule ? [REPORT_NONE_SENTINEL] : []),
  ];
}

/**
 * Editor expand: strip deny-all marker; if reports module on and no report.* rows,
 * show tier default reports so Save does not accidentally wipe defaults.
 */
export function entitlementsForEditor(
  ents: readonly string[],
  baseTier: string,
): string[] {
  const cleaned = ents.filter((e) => e !== REPORT_NONE_SENTINEL);
  const hasExplicit = cleaned.some((e) => e.startsWith('report.'));
  if (hasExplicit) return cleaned;
  if (cleaned.includes('reports') || cleaned.includes('basic_reports')) {
    return [...cleaned, ...defaultReportIdsForTier(asSystemBaseTier(baseTier))];
  }
  return cleaned;
}

/** Reject unknown entitlement ids (except deny-all sentinel). */
export function findUnknownEntitlements(features: readonly string[]): string[] {
  const unknown: string[] = [];
  for (const raw of features) {
    const id = String(raw ?? '').trim();
    if (!id || id === REPORT_NONE_SENTINEL) continue;
    if (id.startsWith('report.')) {
      if (!isPlanReportId(id)) unknown.push(id);
    } else if (!isPlanFeatureId(id)) {
      unknown.push(id);
    }
  }
  return unknown;
}

export function planSsotFingerprint(): {
  moduleCount: number;
  reportCount: number;
  limitsClosed: boolean;
  reportUnique: boolean;
} {
  const missing = assertPlanLimitsClosedUnderCatalog();
  const { dupIds, dupPaths } = assertReportCatalogUnique();
  return {
    moduleCount: PLAN_FEATURE_CATALOG.length,
    reportCount: PLAN_REPORT_IDS.length,
    limitsClosed: missing.length === 0,
    reportUnique: dupIds.length === 0 && dupPaths.length === 0,
  };
}

/**
 * Module access from a planFeatures array — single client/server semantics.
 * Fail-closed: missing/empty list denies (never “allow all”).
 * Note: `basic_reports` and `reports` are distinct catalog ids (no silent alias).
 */
export function planFeaturesAllowModule(
  features: readonly string[] | null | undefined,
  feature: string,
): boolean {
  if (!feature || !Array.isArray(features) || features.length === 0) return false;
  return features.includes(feature);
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
