/**
 * Platform plans + entitlements SSOT (modules and reports).
 *
 * Benchmarks: Stripe Products/Entitlements, Salesforce Editions, HubSpot hubs.
 * - platform_plans: named plans (system + custom)
 * - platform_plan_features: entitlement keys (module ids + report.* + setting.*)
 * - base_tier: quantity limits from PLAN_LIMITS
 */

import type pg from 'pg';
import { PLAN_LIMITS, type TenantBaseTier } from '../../../../shared/types/tenant.js';
import { PLAN_FEATURE_CATALOG } from '../../../../shared/capabilities/planFeatureCatalog.js';
import {
  defaultReportIdsForTier,
  PLAN_REPORT_CATALOG,
  resolveReportAccess,
} from '../../../../shared/capabilities/planReportCatalog.js';
import {
  defaultSettingIdsForTier,
  PLAN_SETTING_CATALOG,
  repairHollowModuleSettings,
  resolveSettingAccess,
} from '../../../../shared/capabilities/planSettingCatalog.js';
import {
  REPORT_NONE_SENTINEL,
  SETTING_NONE_SENTINEL,
  SYSTEM_BASE_TIERS,
  assertPlanLimitsClosedUnderCatalog,
  assertReportCatalogUnique,
  findUnknownEntitlements,
  isSystemBaseTier,
  normalizeEntitlementsForSave,
  planFeaturesAllowModule,
  planSsotFingerprint,
} from '../../../../shared/capabilities/planEntitlementSsot.js';
import logger from '../../utils/logger.js';

const SYSTEM_TIERS: TenantBaseTier[] = [...SYSTEM_BASE_TIERS];

export { REPORT_NONE_SENTINEL, SETTING_NONE_SENTINEL };

export interface PlatformPlanRow {
  slug: string;
  name: string;
  description: string;
  baseTier: TenantBaseTier;
  isSystem: boolean;
  isActive: boolean;
  sortOrder: number;
}

type EntitlementCache = Map<string, string[]>;
type MetaCache = Map<string, PlatformPlanRow>;

let entitlementCache: EntitlementCache | null = null;
let metaCache: MetaCache | null = null;
let ensurePromise: Promise<void> | null = null;

function defaultFeatures(tier: TenantBaseTier): string[] {
  return [...(PLAN_LIMITS[tier]?.features ?? PLAN_LIMITS.FREE.features)];
}

function isBaseTier(value: string): value is TenantBaseTier {
  return isSystemBaseTier(value);
}

function assertSharedCatalogSsot(): void {
  const missing = assertPlanLimitsClosedUnderCatalog();
  if (missing.length) {
    throw new Error(`PLAN_LIMITS drift vs PLAN_FEATURE_CATALOG: ${missing.join(', ')}`);
  }
  const { dupIds, dupPaths, dupHubKeys } = assertReportCatalogUnique();
  if (dupIds.length || dupPaths.length || dupHubKeys.length) {
    throw new Error(
      `PLAN_REPORT_CATALOG not unique: ids=${dupIds.join(',')} paths=${dupPaths.join(',')} hubs=${dupHubKeys.join(',')}`,
    );
  }
}

async function ensureSchema(masterPool: pg.Pool): Promise<void> {
  if (!ensurePromise) {
    ensurePromise = (async () => {
      await masterPool.query(`
        CREATE TABLE IF NOT EXISTS platform_plans (
          slug TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          base_tier TEXT NOT NULL
            CHECK (base_tier IN ('FREE', 'STARTER', 'PROFESSIONAL', 'ENTERPRISE')),
          is_system BOOLEAN NOT NULL DEFAULT false,
          is_active BOOLEAN NOT NULL DEFAULT true,
          sort_order INTEGER NOT NULL DEFAULT 100,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_by TEXT
        )
      `);
      await masterPool.query(`
        CREATE TABLE IF NOT EXISTS platform_plan_features (
          plan TEXT NOT NULL,
          feature TEXT NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_by TEXT,
          PRIMARY KEY (plan, feature)
        )
      `);
      await masterPool.query(
        `ALTER TABLE platform_plan_features DROP CONSTRAINT IF EXISTS platform_plan_features_plan_check`,
      );
      for (const tier of SYSTEM_TIERS) {
        await masterPool.query(
          `INSERT INTO platform_plans (slug, name, description, base_tier, is_system, is_active, sort_order, updated_by)
           VALUES ($1, $2, $3, $1, true, true, $4, 'system-seed')
           ON CONFLICT (slug) DO NOTHING`,
          [
            tier,
            tier === 'FREE'
              ? 'Free'
              : tier.charAt(0) + tier.slice(1).toLowerCase(),
            `${tier} system plan`,
            SYSTEM_TIERS.indexOf(tier) * 10 + 10,
          ],
        );
      }
    })().catch((err) => {
      ensurePromise = null;
      throw err;
    });
  }
  await ensurePromise;
}

async function seedEntitlementsIfEmpty(masterPool: pg.Pool, slug: string, tier: TenantBaseTier): Promise<void> {
  const { rows } = await masterPool.query<{ c: number }>(
    `SELECT COUNT(*)::int AS c FROM platform_plan_features WHERE plan = $1`,
    [slug],
  );
  if ((rows[0]?.c ?? 0) > 0) return;
  const features = [
    ...defaultFeatures(tier),
    ...defaultReportIdsForTier(tier),
  ];
  for (const feature of features) {
    await masterPool.query(
      `INSERT INTO platform_plan_features (plan, feature, updated_by)
       VALUES ($1, $2, 'system-seed')
       ON CONFLICT (plan, feature) DO NOTHING`,
      [slug, feature],
    );
  }
}

export async function hydratePlanFeatureCache(masterPool: pg.Pool): Promise<void> {
  assertSharedCatalogSsot();
  await ensureSchema(masterPool);

  const { rows: planRows } = await masterPool.query<{
    slug: string;
    name: string;
    description: string;
    base_tier: TenantBaseTier;
    is_system: boolean;
    is_active: boolean;
    sort_order: number;
  }>(
    `SELECT slug, name, description, base_tier, is_system, is_active, sort_order
     FROM platform_plans ORDER BY sort_order, slug`,
  );

  if (planRows.length === 0) {
    for (const tier of SYSTEM_TIERS) {
      await masterPool.query(
        `INSERT INTO platform_plans (slug, name, description, base_tier, is_system, is_active, sort_order, updated_by)
         VALUES ($1, $2, $3, $1, true, true, $4, 'system-seed')
         ON CONFLICT (slug) DO NOTHING`,
        [tier, tier, `${tier} system plan`, SYSTEM_TIERS.indexOf(tier) * 10 + 10],
      );
    }
    return hydratePlanFeatureCache(masterPool);
  }

  // Seed modules (+ default reports) only when a plan has zero entitlement rows.
  // Do NOT auto-insert report.* when an admin saved modules without reports — that
  // would undo an intentional empty/default matrix on every boot.
  for (const p of planRows) {
    await seedEntitlementsIfEmpty(masterPool, p.slug, p.base_tier);
  }

  const { rows: featRows } = await masterPool.query<{ plan: string; feature: string }>(
    `SELECT plan, feature FROM platform_plan_features ORDER BY plan, feature`,
  );

  const nextMeta: MetaCache = new Map();
  for (const p of planRows) {
    nextMeta.set(p.slug, {
      slug: p.slug,
      name: p.name,
      description: p.description,
      baseTier: p.base_tier,
      isSystem: p.is_system,
      isActive: p.is_active,
      sortOrder: p.sort_order,
    });
  }

  const nextEnt: EntitlementCache = new Map();
  for (const row of featRows) {
    const list = nextEnt.get(row.plan) || [];
    if (!list.includes(row.feature)) list.push(row.feature);
    nextEnt.set(row.plan, list);
  }
  for (const slug of nextMeta.keys()) {
    if (!nextEnt.has(slug)) nextEnt.set(slug, []);
  }

  // Never leave hollow/orphan restaurant module↔setting rows in cache or DB.
  for (const [slug, raw] of nextEnt) {
    const repaired = repairHollowModuleSettings(raw);
    nextEnt.set(slug, repaired);
    for (const feature of repaired) {
      if (raw.includes(feature)) continue;
      await masterPool.query(
        `INSERT INTO platform_plan_features (plan, feature, updated_by)
         VALUES ($1, $2, 'hollow-module-repair')
         ON CONFLICT (plan, feature) DO NOTHING`,
        [slug, feature],
      );
    }
    for (const feature of raw) {
      if (repaired.includes(feature)) continue;
      await masterPool.query(
        `DELETE FROM platform_plan_features WHERE plan = $1 AND feature = $2`,
        [slug, feature],
      );
    }
  }

  // Enforce: every system tier exists in registry after hydrate
  for (const tier of SYSTEM_TIERS) {
    if (!nextMeta.has(tier)) {
      throw new Error(`SSOT drift: system plan '${tier}' missing from platform_plans`);
    }
  }

  metaCache = nextMeta;
  entitlementCache = nextEnt;
  logger.info('Plan entitlement cache hydrated', {
    plans: nextMeta.size,
    entitlementRows: featRows.length,
    ssot: planSsotFingerprint(),
  });
}

function coldFeatures(plan: string): string[] {
  const tier = isBaseTier(plan) ? plan : 'FREE';
  return [
    ...defaultFeatures(tier),
    ...defaultReportIdsForTier(tier),
    ...defaultSettingIdsForTier(tier),
  ];
}

/** All entitlements for a plan slug (modules + report.* + setting.*). */
export function getPlanFeatures(plan: string): string[] {
  const slug = String(plan || 'FREE').trim().toUpperCase() || 'FREE';
  if (entitlementCache) {
    // Hydrated: unknown slug is fail-closed empty (never silent FREE pack)
    if (entitlementCache.has(slug)) {
      return repairHollowModuleSettings(entitlementCache.get(slug) || []);
    }
    // Case / whitespace drift between tenants.plan and platform_plans.slug
    for (const [key, feats] of entitlementCache) {
      if (String(key).trim().toUpperCase() === slug) {
        return repairHollowModuleSettings(feats || []);
      }
    }
    return [];
  }
  return repairHollowModuleSettings(coldFeatures(slug));
}

export function getPlanMeta(plan: string): PlatformPlanRow | null {
  const slug = plan || 'FREE';
  if (metaCache?.has(slug)) return metaCache.get(slug)!;
  if (isBaseTier(slug)) {
    return {
      slug,
      name: slug,
      description: '',
      baseTier: slug,
      isSystem: true,
      isActive: true,
      sortOrder: SYSTEM_TIERS.indexOf(slug) * 10 + 10,
    };
  }
  return null;
}

export function getPlanBaseTier(plan: string): TenantBaseTier {
  return getPlanMeta(plan)?.baseTier ?? (isBaseTier(plan) ? plan : 'FREE');
}

export function resolvePlanLimits(plan: string) {
  return PLAN_LIMITS[getPlanBaseTier(plan)];
}

/**
 * Ensure plan slug exists and is active in platform_plans (after hydrate).
 * Prevents assigning typo / deleted custom plans (which would cold-fall to FREE limits).
 */
export async function assertPlanAssignable(
  masterPool: pg.Pool,
  plan: string,
): Promise<PlatformPlanRow> {
  await hydratePlanFeatureCache(masterPool);
  const slug = String(plan || '').trim().toUpperCase();
  const meta = getPlanMeta(slug);
  if (!meta || !meta.isActive) {
    throw new Error(`Unknown or inactive plan '${slug}'`);
  }
  return meta;
}

export function planHasFeature(plan: string, feature: string): boolean {
  return planFeaturesAllowModule(getPlanFeatures(plan), feature);
}

/** Report access: explicit report.* OR (legacy) reports module with defaults for base tier. */
export function planHasReport(plan: string, reportId: string): boolean {
  return resolveReportAccess(getPlanFeatures(plan), reportId, getPlanBaseTier(plan));
}

/** Setting/capability unlock: explicit setting.* OR tier defaults when none stored. */
export function planHasSetting(plan: string, capabilityId: string): boolean {
  return resolveSettingAccess(getPlanFeatures(plan), capabilityId, getPlanBaseTier(plan));
}

export function plansThatIncludeFeature(feature: string): string[] {
  const slugs = metaCache
    ? [...metaCache.keys()]
    : [...SYSTEM_TIERS];
  return slugs.filter((s) => planHasFeature(s, feature));
}

export function getAllPlanFeatures(): Record<string, string[]> {
  if (!entitlementCache) {
    const cold: Record<string, string[]> = {};
    for (const t of SYSTEM_TIERS) cold[t] = coldFeatures(t);
    return cold;
  }
  const out: Record<string, string[]> = {};
  for (const [k, v] of entitlementCache) out[k] = [...v];
  return out;
}

export function listCachedPlans(): PlatformPlanRow[] {
  if (!metaCache) {
    return SYSTEM_TIERS.map((slug, i) => ({
      slug,
      name: slug,
      description: '',
      baseTier: slug,
      isSystem: true,
      isActive: true,
      sortOrder: i * 10 + 10,
    }));
  }
  return [...metaCache.values()].sort((a, b) => a.sortOrder - b.sortOrder || a.slug.localeCompare(b.slug));
}

/** Test helper */
export function __setPlanFeatureCacheForTests(
  next: Record<string, string[]> | null,
  metas?: PlatformPlanRow[] | null,
): void {
  if (!next) {
    entitlementCache = null;
    metaCache = null;
    return;
  }
  entitlementCache = new Map(Object.entries(next).map(([k, v]) => [k, [...v]]));
  if (metas) {
    metaCache = new Map(metas.map((m) => [m.slug, m]));
  } else {
    metaCache = new Map(
      Object.keys(next).map((slug) => [
        slug,
        {
          slug,
          name: slug,
          description: '',
          baseTier: isBaseTier(slug) ? slug : 'FREE',
          isSystem: isBaseTier(slug),
          isActive: true,
          sortOrder: 100,
        },
      ]),
    );
  }
}

export async function listPlanFeatureMatrix(masterPool: pg.Pool): Promise<{
  catalog: typeof PLAN_FEATURE_CATALOG;
  reportCatalog: typeof PLAN_REPORT_CATALOG;
  settingCatalog: typeof PLAN_SETTING_CATALOG;
  plans: Record<string, string[]>;
  planMeta: PlatformPlanRow[];
}> {
  await hydratePlanFeatureCache(masterPool);
  return {
    catalog: PLAN_FEATURE_CATALOG,
    reportCatalog: PLAN_REPORT_CATALOG,
    settingCatalog: PLAN_SETTING_CATALOG,
    plans: getAllPlanFeatures(),
    planMeta: listCachedPlans(),
  };
}

export async function createPlatformPlan(
  masterPool: pg.Pool,
  input: {
    slug: string;
    name: string;
    description?: string;
    baseTier: TenantBaseTier;
    cloneFrom?: string;
  },
  actor: string,
): Promise<PlatformPlanRow> {
  await ensureSchema(masterPool);
  await hydratePlanFeatureCache(masterPool);
  const slug = input.slug.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_');
  if (slug.length < 2 || slug.length > 63 || !/^[A-Z]/.test(slug)) {
    throw new Error('Plan slug must be 2–63 characters (A-Z, 0-9, _), start with a letter)');
  }
  if (!isBaseTier(input.baseTier)) {
    throw new Error('baseTier must be FREE, STARTER, PROFESSIONAL, or ENTERPRISE');
  }
  if (!input.name.trim()) {
    throw new Error('Plan name is required');
  }

  const existing = await masterPool.query(`SELECT 1 FROM platform_plans WHERE slug = $1`, [slug]);
  if ((existing.rowCount ?? 0) > 0) {
    throw new Error(`Plan slug '${slug}' already exists`);
  }

  await masterPool.query(
    `INSERT INTO platform_plans (slug, name, description, base_tier, is_system, is_active, sort_order, updated_by)
     VALUES ($1, $2, $3, $4, false, true, $5, $6)`,
    [
      slug,
      input.name.trim(),
      (input.description || '').trim(),
      input.baseTier,
      200 + Math.floor(Math.random() * 100),
      actor,
    ],
  );

  const cloneSource = (input.cloneFrom || input.baseTier).trim().toUpperCase();
  let seed = getPlanFeatures(cloneSource).filter(
    (f) => f !== REPORT_NONE_SENTINEL && f !== SETTING_NONE_SENTINEL,
  );
  if (seed.length === 0) {
    seed = [
      ...defaultFeatures(input.baseTier),
      ...defaultReportIdsForTier(input.baseTier),
      ...defaultSettingIdsForTier(input.baseTier),
    ];
  }
  for (const feature of seed) {
    await masterPool.query(
      `INSERT INTO platform_plan_features (plan, feature, updated_by)
       VALUES ($1, $2, $3)
       ON CONFLICT DO NOTHING`,
      [slug, feature, actor],
    );
  }

  await hydratePlanFeatureCache(masterPool);
  const meta = getPlanMeta(slug);
  if (!meta) throw new Error('Plan created but not readable');
  logger.info(`Platform plan created: ${slug}`, { actor, baseTier: input.baseTier });
  return meta;
}

export async function replacePlanFeatures(
  masterPool: pg.Pool,
  plan: string,
  features: string[],
  actor: string,
): Promise<string[]> {
  const slug = plan.trim().toUpperCase();
  await ensureSchema(masterPool);
  const meta = getPlanMeta(slug) || (await (async () => {
    await hydratePlanFeatureCache(masterPool);
    return getPlanMeta(slug);
  })());
  if (!meta) throw new Error(`Unknown plan '${slug}'`);

  const unknown = findUnknownEntitlements(features);
  if (unknown.length) {
    throw new Error(`Unknown entitlements (not in SSOT catalog): ${unknown.join(', ')}`);
  }
  const normalized = normalizeEntitlementsForSave(features);

  const client = await masterPool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`DELETE FROM platform_plan_features WHERE plan = $1`, [slug]);
    for (const feature of normalized) {
      await client.query(
        `INSERT INTO platform_plan_features (plan, feature, updated_by) VALUES ($1, $2, $3)`,
        [slug, feature, actor],
      );
    }
    await client.query(
      `UPDATE platform_plans SET updated_at = NOW(), updated_by = $2 WHERE slug = $1`,
      [slug, actor],
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  await hydratePlanFeatureCache(masterPool);
  logger.info(`Plan entitlements updated for ${slug}`, { actor, count: normalized.length });
  return getPlanFeatures(slug);
}
