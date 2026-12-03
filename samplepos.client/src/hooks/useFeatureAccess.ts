/**
 * useFeatureAccess — Plan-based module access hook
 *
 * SSOT: TenantConfig.planFeatures from GET /api/tenant/config
 * + shared planFeaturesAllowModule (fail-closed).
 * Do not re-implement includes() checks in Layout/nav — use this hook or the shared helper.
 */

import { planFeaturesAllowModule } from '@shared/capabilities';
import { useTenant } from '../contexts/TenantContext';

/**
 * Returns true iff the tenant's resolved planFeatures includes the feature.
 */
export function useFeatureAccess(feature: string): boolean {
  const { config, loading } = useTenant();
  if (loading) return false;
  return planFeaturesAllowModule(config.planFeatures, feature);
}

/**
 * Returns the full list of plan features for bulk checks.
 */
export function usePlanFeatures(): string[] {
  const { config, loading } = useTenant();
  if (loading) return [];
  return config.planFeatures ?? [];
}

/**
 * Returns the current tenant plan name.
 */
export function useTenantPlan(): string {
  const { config } = useTenant();
  return config.plan ?? 'FREE';
}
