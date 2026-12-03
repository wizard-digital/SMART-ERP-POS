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
 */

import type { Request, Response, NextFunction } from 'express';
import { planFeaturesAllowModule } from '../../../shared/capabilities/planEntitlementSsot.js';
import {
  getPlanFeatures,
  getPlanBaseTier,
  plansThatIncludeFeature,
} from '../modules/platform/planFeatureService.js';
import logger from '../utils/logger.js';

export function requireFeature(feature: string) {
    return (req: Request, res: Response, next: NextFunction): void => {
        const tenant = req.tenant;

        // Single-tenant / dev mode: no tenant resolved → allow through
        if (!tenant) {
            next();
            return;
        }

        // Plan slug may be a custom registry plan (not FREE/STARTER/…); entitlements SSOT = getPlanFeatures
        const plan = String(tenant.plan || 'FREE');
        const features = getPlanFeatures(plan);
        if (!planFeaturesAllowModule(features, feature)) {
            logger.info('Feature blocked by plan', {
                tenantId: tenant.id,
                slug: tenant.slug,
                plan,
                baseTier: getPlanBaseTier(plan),
                feature,
            });
            res.status(403).json({
                success: false,
                error: `Feature '${feature}' is not available on your ${plan} plan. Please upgrade to access this module.`,
                error_code: 'ERR_PLAN_FEATURE_BLOCKED',
                details: {
                    feature,
                    currentPlan: plan,
                    baseTier: getPlanBaseTier(plan),
                    requiredPlans: plansThatIncludeFeature(feature),
                },
            });
            return;
        }

        next();
    };
}
