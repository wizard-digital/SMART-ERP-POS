/**
 * Plan-Based Feature Gating Middleware
 *
 * Guards route groups by checking if the resolved tenant's plan
 * includes the required feature. Uses planFeatureService (DB-backed
 * matrix with PLAN_LIMITS defaults) — same SSOT as tenant config / Platform Plans UI.
 *
 * Usage:
 *   router.use(requireFeature('accounting'));   // gate an entire group
 *   router.get('/foo', requireFeature('pos'), handler);  // gate one route
 *   router.use(requireAnyFeature(['pos', 'inventory'])); // shared surfaces
 */

import type { Request, Response, NextFunction } from 'express';
import { planFeaturesAllowModule } from '../../../shared/capabilities/planEntitlementSsot.js';
import {
  resolveReportAccess,
  resolveReportAccessByHubKey,
  resolveReportAccessByPath,
} from '../../../shared/capabilities/planReportCatalog.js';
import {
  getPlanFeatures,
  getPlanBaseTier,
  plansThatIncludeFeature,
} from '../modules/platform/planFeatureService.js';
import logger from '../utils/logger.js';

function denyPlanFeature(
  req: Request,
  res: Response,
  plan: string,
  featureLabel: string,
  requiredAny: string[],
): void {
  const tenant = req.tenant!;
  // Keep feature/slug in the message — console transport strips metadata objects.
  logger.info(
    `Feature blocked by plan feature=${featureLabel} slug=${tenant.slug} plan=${plan}`,
    {
      tenantId: tenant.id,
      slug: tenant.slug,
      plan,
      baseTier: getPlanBaseTier(plan),
      feature: featureLabel,
      requiredAny,
      path: req.originalUrl || req.url,
    },
  );
  res.status(403).json({
    success: false,
    error: `Feature '${featureLabel}' is not available on your ${plan} plan. Please upgrade to access this module.`,
    error_code: 'ERR_PLAN_FEATURE_BLOCKED',
    details: {
      feature: featureLabel,
      requiredAny,
      currentPlan: plan,
      baseTier: getPlanBaseTier(plan),
      requiredPlans: requiredAny.flatMap((f) => plansThatIncludeFeature(f)),
    },
  });
}

function isEnabledFlagPath(req: Request): boolean {
  const raw = String(req.path || req.url || '').split('?')[0];
  return req.method === 'GET' && (raw === '/enabled' || raw.endsWith('/enabled'));
}

export function requireFeature(feature: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const tenant = req.tenant;

    // Single-tenant / dev mode: no tenant resolved → allow through
    if (!tenant) {
      next();
      return;
    }

    const plan = String(tenant.plan || 'FREE').trim().toUpperCase();
    const features = getPlanFeatures(plan);
    if (!planFeaturesAllowModule(features, feature)) {
      denyPlanFeature(req, res, plan, feature, [feature]);
      return;
    }

    next();
  };
}

/**
 * Same as requireFeature, but GET /enabled always passes.
 * Layout/hooks must read tenant flags on custom plans that omit the parent module
 * (e.g. MODULE_PLAN without restaurant) without spamming ERR_PLAN_FEATURE_BLOCKED.
 */
export function requireFeatureExceptEnabled(feature: string) {
  const gated = requireFeature(feature);
  return (req: Request, res: Response, next: NextFunction): void => {
    if (isEnabledFlagPath(req)) {
      next();
      return;
    }
    gated(req, res, next);
  };
}

/**
 * Shared infrastructure (product catalog, print jobs, AR payments, documents)
 * that several plan modules legitimately use. Allow if ANY listed module is on.
 * Fail-closed when none match.
 */
export function requireAnyFeature(featuresAny: readonly string[]) {
  const required = [...featuresAny].filter(Boolean);
  const label = required.join('|');
  return (req: Request, res: Response, next: NextFunction): void => {
    const tenant = req.tenant;
    if (!tenant) {
      next();
      return;
    }
    if (required.length === 0) {
      denyPlanFeature(req, res, String(tenant.plan || 'FREE'), label || 'unknown', []);
      return;
    }
    const plan = String(tenant.plan || 'FREE').trim().toUpperCase();
    const features = getPlanFeatures(plan);
    const ok = required.some((f) => planFeaturesAllowModule(features, f));
    if (!ok) {
      denyPlanFeature(req, res, plan, label, required);
      return;
    }
    next();
  };
}

/**
 * Per-report entitlement (report.* / hubKey / path). Fail-closed when tenant is resolved.
 * lookup: `report.sales_analysis` | `SALES_REPORT` | `/reports/sales-analysis`
 */
export function requireReport(lookup: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const tenant = req.tenant;
    if (!tenant) {
      next();
      return;
    }
    const plan = String(tenant.plan || 'FREE');
    const features = getPlanFeatures(plan);
    const tier = getPlanBaseTier(plan);
    const key = String(lookup || '').trim();
    let ok = false;
    if (key.startsWith('report.')) {
      ok = resolveReportAccess(features, key, tier);
    } else if (key.startsWith('/')) {
      ok = resolveReportAccessByPath(features, key, tier);
    } else {
      ok = resolveReportAccessByHubKey(features, key, tier);
    }
    if (!ok) {
      denyPlanFeature(req, res, plan, key || 'report', [key]);
      return;
    }
    next();
  };
}
