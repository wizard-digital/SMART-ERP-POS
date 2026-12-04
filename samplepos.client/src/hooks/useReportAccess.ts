/**
 * Report entitlement access — SSOT via TenantConfig.planFeatures (report.* keys)
 * + shared resolveReportAccess / resolveReportAccessByPath.
 * Hub + ReportFeatureGate must use these hooks only (no local tier forks).
 */
import {
  asSystemBaseTier,
  resolveReportAccess,
  resolveReportAccessByHubKey,
  resolveReportAccessByPath,
} from '@shared/capabilities';
import { useCallback } from 'react';
import { useTenant } from '../contexts/TenantContext';
import { usePlanFeatures } from './useFeatureAccess';

export function useReportAccess(reportId: string): boolean {
  const features = usePlanFeatures();
  const { config, loading } = useTenant();
  if (loading) return false;
  return resolveReportAccess(features, reportId, asSystemBaseTier(config.planBaseTier || config.plan));
}

export function useReportPathAccess(path: string): boolean {
  const features = usePlanFeatures();
  const { config, loading } = useTenant();
  if (loading) return false;
  return resolveReportAccessByPath(
    features,
    path,
    asSystemBaseTier(config.planBaseTier || config.plan),
  );
}

/** Stable callback for hubs/catalogs that filter many paths. */
export function useReportPathAllows(): (path: string) => boolean {
  const features = usePlanFeatures();
  const { config, loading } = useTenant();
  return useCallback(
    (path: string) => {
      if (loading) return false;
      return resolveReportAccessByPath(
        features,
        path,
        asSystemBaseTier(config.planBaseTier || config.plan),
      );
    },
    [features, config.plan, config.planBaseTier, loading],
  );
}

/** Stable callback for Reports hub cards (REPORT_OPTIONS.value = hubKey). */
export function useReportHubAllows(): (hubKey: string) => boolean {
  const features = usePlanFeatures();
  const { config, loading } = useTenant();
  return useCallback(
    (hubKey: string) => {
      if (loading) return false;
      return resolveReportAccessByHubKey(
        features,
        hubKey,
        asSystemBaseTier(config.planBaseTier || config.plan),
      );
    },
    [features, config.plan, config.planBaseTier, loading],
  );
}
