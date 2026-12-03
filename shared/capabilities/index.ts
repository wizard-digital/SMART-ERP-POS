export {
  TENANT_CAPABILITY_CATALOG,
  getTenantCapability,
  listTenantCapabilities,
  liveCapabilitySettingsKeys,
  type TenantCapabilityDef,
  type TenantCapabilityId,
  type TenantCapabilityKind,
  type TenantCapabilityLifecycle,
  type TenantCapabilityGroup,
  type TenantCapabilitySettingsKey,
} from './tenantCapabilityCatalog.js';

export {
  resolveTenantCapabilities,
  isCapabilityEnabled,
  buildCapabilityTogglePatch,
  snapshotFlagsFromSettings,
  type TenantCapabilityFlagSnapshot,
  type ResolvedTenantCapability,
  type CapabilityBlockReason,
} from './resolveTenantCapabilities.js';

export {
  TENANT_BUSINESS_PACK_CATALOG,
  TENANT_BUSINESS_PACK_IDS,
  DEFAULT_TENANT_BUSINESS_PACK,
  getTenantBusinessPack,
  resolveTenantBusinessPack,
  normalizeTenantBusinessPackId,
  isTenantBusinessPackId,
  assertBusinessPackAllowedForPlan,
  type TenantBusinessPackId,
  type TenantBusinessPackDef,
  type TenantBusinessPackSettings,
} from './tenantBusinessPackSsot.js';

export {
  PLAN_FEATURE_CATALOG,
  PLAN_FEATURE_IDS,
  isPlanFeatureId,
  normalizePlanFeatureIds,
  partitionPlanEntitlements,
  type PlanFeatureDef,
} from './planFeatureCatalog.js';

export {
  PLAN_REPORT_CATALOG,
  PLAN_REPORT_IDS,
  isPlanReportId,
  getPlanReport,
  getPlanReportByPath,
  normalizePlanReportIds,
  defaultReportIdsForTier,
  resolveReportAccess,
  resolveReportAccessByPath,
  type PlanReportDef,
} from './planReportCatalog.js';

export {
  SYSTEM_BASE_TIERS,
  REPORT_NONE_SENTINEL,
  isSystemBaseTier,
  asSystemBaseTier,
  assertPlanLimitsClosedUnderCatalog,
  assertReportCatalogUnique,
  normalizeEntitlementsForSave,
  entitlementsForEditor,
  findUnknownEntitlements,
  planSsotFingerprint,
  planFeaturesAllowModule,
  minimumDefaultTierForFeature,
  type SystemBaseTier,
} from './planEntitlementSsot.js';
