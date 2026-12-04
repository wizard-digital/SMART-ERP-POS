/**
 * Plan setting entitlements — which Settings → Optional modules / engines
 * this tenant's plan unlocks (setting.<capabilityId>).
 * SSOT: resolveSettingAccess + TenantConfig.planFeatures.
 */
import { asSystemBaseTier, resolveSettingAccess } from '@shared/capabilities';
import { useCallback } from 'react';
import { useTenant } from '../contexts/TenantContext';
import { usePlanFeatures } from './useFeatureAccess';

export function useSettingAccess(capabilityId: string): boolean {
  const features = usePlanFeatures();
  const { config, loading } = useTenant();
  if (loading) return false;
  return resolveSettingAccess(
    features,
    capabilityId,
    asSystemBaseTier(config.planBaseTier || config.plan),
  );
}

/** Stable callback for Settings panels that filter many capability rows. */
export function useSettingAccessAllows(): (capabilityId: string) => boolean {
  const features = usePlanFeatures();
  const { config, loading } = useTenant();
  return useCallback(
    (capabilityId: string) => {
      if (loading) return false;
      return resolveSettingAccess(
        features,
        capabilityId,
        asSystemBaseTier(config.planBaseTier || config.plan),
      );
    },
    [features, config.plan, config.planBaseTier, loading],
  );
}
