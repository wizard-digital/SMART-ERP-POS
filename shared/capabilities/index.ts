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
  getPlanReportByHubKey,
  normalizePlanReportIds,
  defaultReportIdsForTier,
  resolveReportAccess,
  resolveReportAccessByPath,
  resolveReportAccessByHubKey,
  type PlanReportDef,
} from './planReportCatalog.js';

export {
  PLAN_SETTING_CATALOG,
  PLAN_SETTING_IDS,
  PLAN_SETTING_PREFIX,
  RESTAURANT_SETTING_COMPANIONS,
  isPlanSettingId,
  getPlanSetting,
  getPlanSettingByCapability,
  normalizePlanSettingIds,
  defaultSettingIdsForTier,
  resolveSettingAccess,
  findHollowModuleSettingViolations,
  repairHollowModuleSettings,
  type PlanSettingDef,
} from './planSettingCatalog.js';

export {
  SYSTEM_BASE_TIERS,
  REPORT_NONE_SENTINEL,
  SETTING_NONE_SENTINEL,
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

export {
  PLAN_NESTED_SURFACE_GATES,
  PLAN_MODULE_REQUIRES,
  INVENTORY_NAV_PLAN_FEATURE,
  ACCOUNTING_NAV_PLAN_FEATURE,
  CASHIER_NAV_PLAN_FEATURE,
  nestedFeatureForPath,
  missingModuleCompanions,
  expandPlanModuleCompanions,
} from './planModuleSurfaceSsot.js';
