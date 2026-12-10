// Billing Service — Subscription & Usage Tracking
// File: SamplePOS.Server/src/modules/platform/billingService.ts
//
// Manages subscription plans, usage tracking, and billing events.
// Stripe integration is stubbed — ready for real implementation.

import type pg from 'pg';
import { tenantRepository } from './tenantRepository.js';
import { type TenantPlan, type BillingInfo, normalizeTenant } from '../../../../shared/types/tenant.js';
import { invalidateTenantCache } from '../../middleware/tenantMiddleware.js';
import logger from '../../utils/logger.js';
import { getBusinessDate, formatDateBusiness } from '../../utils/dateRange.js';

export const billingService = {
  /**
   * Get billing info for a tenant
   */
  async getBillingInfo(masterPool: pg.Pool, tenantId: string): Promise<BillingInfo> {
    const tenant = await tenantRepository.findById(masterPool, tenantId);
    if (!tenant) throw new Error('Tenant not found');

    // Calculate current billing period
    const now = new Date();
    const periodStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const periodEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0);

    // Get plan pricing (placeholder — would come from Stripe in production)
    const planPricing: Record<string, number> = {
      FREE: 0,
      STARTER: 29,
      PROFESSIONAL: 99,
      ENTERPRISE: 299,
    };

    // Map tenant status to billing status
    const statusMap: Record<string, BillingInfo['status']> = {
      ACTIVE: 'ACTIVE',
      PROVISIONING: 'TRIALING',
      SUSPENDED: 'PAST_DUE',
      DEACTIVATED: 'CANCELLED',
    };

    // Resolve custom plan slugs via their base tier so custom plans never display $0
    const { getPlanBaseTier } = await import('./planFeatureService.js');
    const baseTier = getPlanBaseTier(String(tenant.plan));

    return {
      tenantId,
      plan: tenant.plan as TenantPlan,
      status: statusMap[tenant.status] || 'CANCELLED',
      currentPeriodStart: formatDateBusiness(periodStart),
      currentPeriodEnd: formatDateBusiness(periodEnd),
      amount: planPricing[tenant.plan] ?? planPricing[baseTier] ?? 0,
      currency: tenant.currency || 'USD',
      nextBillingDate: formatDateBusiness(periodEnd),
      cancelAtPeriodEnd: false,
    };
  },

  /**
   * Change a tenant's plan
   */
  async changePlan(
    masterPool: pg.Pool,
    tenantId: string,
    newPlan: TenantPlan,
    actor: string
  ): Promise<void> {
    const tenant = await tenantRepository.findById(masterPool, tenantId);
    if (!tenant) throw new Error('Tenant not found');

    const oldPlan = tenant.plan;
    const { resolvePlanLimits, assertPlanAssignable } = await import('./planFeatureService.js');
    await assertPlanAssignable(masterPool, String(newPlan));
    const limits = resolvePlanLimits(String(newPlan));

    await tenantRepository.update(masterPool, tenantId, {
      plan: newPlan,
      maxUsers: limits.maxUsers,
      maxProducts: limits.maxProducts,
      maxLocations: limits.maxLocations,
      storageLimitMb: limits.storageLimitMb,
    });

    await tenantRepository.logAudit(masterPool, tenantId, 'PLAN_CHANGED', actor, {
      oldPlan,
      newPlan,
    });

    await tenantRepository.recordBillingEvent(masterPool, tenantId, 'PLAN_CHANGED', 1, {
      oldPlan,
      newPlan,
    });

    invalidateTenantCache(tenantId, tenant.slug);

    logger.info(`Plan changed for tenant ${tenant.slug}: ${oldPlan} → ${newPlan}`);
  },

  /**
   * Check if a tenant is within their plan limits
   */
  async checkLimits(
    masterPool: pg.Pool,
    tenantPool: pg.Pool,
    tenantId: string
  ): Promise<{
    withinLimits: boolean;
    usage: Record<string, { current: number; max: number; exceeded: boolean }>;
  }> {
    const tenant = await tenantRepository.findById(masterPool, tenantId);
    if (!tenant) throw new Error('Tenant not found');

    // Query current usage
    const [userCount, productCount, txnCount] = await Promise.all([
      tenantPool.query('SELECT COUNT(*)::int as count FROM users WHERE is_active = true'),
      tenantPool.query('SELECT COUNT(*)::int as count FROM products WHERE is_active = true'),
      tenantPool.query(
        `SELECT COUNT(*)::int as count FROM sales
         WHERE sale_date >= date_trunc('month', CURRENT_DATE)
           AND status = 'COMPLETED'`
      ),
    ]);

    const users = userCount.rows[0]?.count || 0;
    const products = productCount.rows[0]?.count || 0;
    const transactions = txnCount.rows[0]?.count || 0;

    // Transaction limits from plan base_tier (custom slugs → resolvePlanLimits SSOT)
    const { resolvePlanLimits } = await import('./planFeatureService.js');
    const planLimits = resolvePlanLimits(String(tenant.plan));
    const maxTxn = planLimits.maxProducts * 10; // heuristic: 10x products as txn cap

    const usage = {
      users: { current: users, max: tenant.max_users, exceeded: users > tenant.max_users },
      products: { current: products, max: tenant.max_products, exceeded: products > tenant.max_products },
      transactionsThisMonth: { current: transactions, max: maxTxn, exceeded: transactions > maxTxn },
    };

    return {
      withinLimits: !usage.users.exceeded && !usage.products.exceeded && !usage.transactionsThisMonth.exceeded,
      usage,
    };
  },

  /**
   * Record a billable event (sale completed, user added, etc.)
   */
  async recordEvent(
    masterPool: pg.Pool,
    tenantId: string,
    eventType: string,
    quantity: number = 1,
    metadata?: Record<string, unknown>
  ): Promise<void> {
    await tenantRepository.recordBillingEvent(masterPool, tenantId, eventType, quantity, metadata);
  },

  /**
   * Get usage summary for billing period
   */
  async getUsageSummary(
    masterPool: pg.Pool,
    tenantId: string,
    period?: string
  ): Promise<{
    period: string;
    events: { eventType: string; totalQuantity: number }[];
    totalEvents: number;
  }> {
    const billingPeriod = period || getBusinessDate();
    const events = await tenantRepository.getBillingEvents(masterPool, tenantId, billingPeriod);
    const totalEvents = events.reduce((sum, e) => sum + e.totalQuantity, 0);

    return { period: billingPeriod, events, totalEvents };
  },

  /**
   * Get all tenants with upcoming billing (for batch processing)
   */
  async getTenantsForBilling(masterPool: pg.Pool): Promise<string[]> {
    const result = await masterPool.query(
      `SELECT id FROM tenants WHERE status = 'ACTIVE' AND plan != 'FREE'`
    );
    return result.rows.map((r: { id: string }) => r.id);
  },
};
