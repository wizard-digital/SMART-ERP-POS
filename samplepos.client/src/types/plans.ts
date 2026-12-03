/**
 * Plan feature defaults — SSOT re-export from shared/types/tenant PLAN_LIMITS.
 * Live tenant access must use TenantConfig.planFeatures from GET /api/tenant/config
 * (backed by platform_plan_features via planFeatureService). Do not fork feature lists here.
 */
export { PLAN_LIMITS, type TenantPlan as PlanName } from '../../../shared/types/tenant';
