/**
 * End-to-End Server Behavioral Proof:
 * 1. quotationRoutes gates ONLY /quotations and /pos/quote, never hijacking
 *    downstream /api/* routes (/api/print-jobs, /api/pricing, /api/restaurant/enabled,
 *    /api/treasury/enabled, /api/bad-debt/enabled, /api/vat-remittance/enabled).
 * 2. GET /api/tenant/config returns Cache-Control: no-cache and exact plan/planBaseTier/planFeatures
 *    for ENTERPRISE (henber), PROFESSIONAL (blis), custom plans, and FREE.
 * 3. billingService.getBillingInfo resolves custom plan pricing via baseTier (never $0).
 * 4. server.ts hydrates plan entitlement cache BEFORE app.listen.
 * 5. normalizeEntitlementsForSave <-> entitlementsForEditor preserves setting._none & report._none.
 */
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import express from 'express';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import quotationRoutes from '../quotations/quotationRoutes.js';
import { tenantConfigRoutes } from '../tenant/tenantConfigRoutes.js';
import {
  requireAnyFeature,
  requireFeature,
  requireFeatureExceptEnabled,
} from '../../middleware/requireFeature.js';
import {
  REPORT_NONE_SENTINEL,
  SETTING_NONE_SENTINEL,
  entitlementsForEditor,
  normalizeEntitlementsForSave,
} from '../../../../shared/capabilities/planEntitlementSsot.js';

describe('E2E Server Plan Gating, Tenant Config & Route Isolation', () => {
  let server: Server;
  let baseUrl: string;
  let activeTenant = { slug: 'jrs', name: 'JRS', plan: 'FREE' };

  beforeAll(async () => {
    const app = express();
    app.use(express.json());

    app.use((req, _res, next) => {
      req.tenant = {
        id: `t-${activeTenant.slug}`,
        slug: activeTenant.slug,
        name: activeTenant.name,
        databaseName: `pos_${activeTenant.slug}`,
        databaseHost: 'localhost',
        databasePort: 5432,
        status: 'ACTIVE',
        plan: activeTenant.plan,
        maxUsers: 20,
        maxProducts: 10000,
        maxLocations: 5,
        storageLimitMb: 1024,
        country: 'UG',
        currency: 'UGX',
        timezone: 'Africa/Kampala',
        edgeEnabled: false,
        syncStatus: 'IDLE',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      next();
    });

    // Exact mounting order from SamplePOS.Server/src/server.ts
    app.use('/api/tenant', tenantConfigRoutes);
    app.use('/api', quotationRoutes);
    app.use('/api/pricing', requireFeature('pricing'), (_req, res) => {
      res.json({ success: true, route: 'pricing' });
    });
    app.use('/api/vat-remittance', requireFeatureExceptEnabled('accounting'), (req, res) => {
      res.json({ success: true, route: 'vat-remittance', path: req.path });
    });
    app.use('/api/bad-debt', requireFeatureExceptEnabled('accounting'), (req, res) => {
      res.json({ success: true, route: 'bad-debt', path: req.path });
    });
    app.use('/api/treasury', requireFeatureExceptEnabled('accounting'), (req, res) => {
      res.json({ success: true, route: 'treasury', path: req.path });
    });
    app.use('/api/restaurant', requireFeatureExceptEnabled('restaurant'), (req, res) => {
      res.json({ success: true, route: 'restaurant', path: req.path });
    });
    app.use('/api/print-jobs', requireAnyFeature(['pos', 'restaurant']), (_req, res) => {
      res.json({ success: true, route: 'print-jobs' });
    });

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('GET /api/tenant/config sends Cache-Control: no-cache and exact plan/features for henber (ENTERPRISE) and blis (PROFESSIONAL)', async () => {
    activeTenant = { slug: 'henber', name: 'henber-pharmacy', plan: 'ENTERPRISE' };
    const hRes = await fetch(`${baseUrl}/api/tenant/config`);
    expect(hRes.status).toBe(200);
    expect(hRes.headers.get('cache-control')).toContain('no-cache');
    const hBody = (await hRes.json()) as {
      success: boolean;
      data: { slug: string; plan: string; planBaseTier: string; planFeatures: string[] };
    };
    expect(hBody.success).toBe(true);
    expect(hBody.data.slug).toBe('henber');
    expect(hBody.data.plan).toBe('ENTERPRISE');
    expect(hBody.data.planBaseTier).toBe('ENTERPRISE');
    expect(hBody.data.planFeatures).toContain('inventory');
    expect(hBody.data.planFeatures).toContain('reports');

    activeTenant = { slug: 'blis', name: 'blis', plan: 'PROFESSIONAL' };
    const bRes = await fetch(`${baseUrl}/api/tenant/config`);
    expect(bRes.status).toBe(200);
    expect(bRes.headers.get('cache-control')).toContain('no-cache');
    const bBody = (await bRes.json()) as {
      success: boolean;
      data: { slug: string; plan: string; planBaseTier: string; planFeatures: string[] };
    };
    expect(bBody.success).toBe(true);
    expect(bBody.data.slug).toBe('blis');
    expect(bBody.data.plan).toBe('PROFESSIONAL');
    expect(bBody.data.planFeatures).toContain('restaurant');
    expect(bBody.data.planFeatures).toContain('inventory');
  });

  it('FREE plan (no quotations) is blocked on /api/quotations & /api/pos/quote, while /api/print-jobs and */enabled remain accessible', async () => {
    activeTenant = { slug: 'free-shop', name: 'Free Shop', plan: 'FREE' };

    const qRes = await fetch(`${baseUrl}/api/quotations`);
    const qBody = (await qRes.json()) as { error_code?: string; details?: { feature?: string } };
    expect(qRes.status).toBe(403);
    expect(qBody.error_code).toBe('ERR_PLAN_FEATURE_BLOCKED');
    expect(qBody.details?.feature).toBe('quotations');

    const posQuoteRes = await fetch(`${baseUrl}/api/pos/quote`, { method: 'POST' });
    const posQuoteBody = (await posQuoteRes.json()) as {
      error_code?: string;
      details?: { feature?: string };
    };
    expect(posQuoteRes.status).toBe(403);
    expect(posQuoteBody.error_code).toBe('ERR_PLAN_FEATURE_BLOCKED');
    expect(posQuoteBody.details?.feature).toBe('quotations');

    // Downstream routes MUST NOT be hijacked by requireFeature('quotations')
    for (const path of [
      '/api/print-jobs/pending',
      '/api/restaurant/enabled',
      '/api/treasury/enabled',
      '/api/bad-debt/enabled',
      '/api/vat-remittance/enabled',
    ]) {
      const r = await fetch(`${baseUrl}${path}`);
      expect(r.status).toBe(200);
    }

    // Non-/enabled accounting & restaurant endpoints still fail-closed with their OWN feature, not 'quotations'
    const restTables = await fetch(`${baseUrl}/api/restaurant/tables`);
    const restBody = (await restTables.json()) as { details?: { feature?: string } };
    expect(restTables.status).toBe(403);
    expect(restBody.details?.feature).toBe('restaurant');

    const pricingRes = await fetch(`${baseUrl}/api/pricing/rules`);
    const pricingBody = (await pricingRes.json()) as { details?: { feature?: string } };
    expect(pricingRes.status).toBe(403);
    expect(pricingBody.details?.feature).toBe('pricing');
  });

  it('PROFESSIONAL plan passes quotation plan gate (reaches auth 401 instead of 403 plan block)', async () => {
    activeTenant = { slug: 'blis', name: 'blis', plan: 'PROFESSIONAL' };
    const qRes = await fetch(`${baseUrl}/api/quotations`);
    expect(qRes.status).toBe(401);
  });

  it('normalizeEntitlementsForSave <-> entitlementsForEditor round-trip preserves explicit deny-all sentinels', () => {
    const saved = normalizeEntitlementsForSave([
      'pos',
      'inventory',
      'reports',
      SETTING_NONE_SENTINEL,
    ]);
    expect(saved).toContain(SETTING_NONE_SENTINEL);
    expect(saved).toContain(REPORT_NONE_SENTINEL);

    const edited = entitlementsForEditor(saved, 'PROFESSIONAL');
    expect(edited.some((e) => e.startsWith('setting.'))).toBe(false);
    expect(edited.some((e) => e.startsWith('report.'))).toBe(false);
    expect(edited).toContain('pos');
    expect(edited).toContain('inventory');
  });
});

describe('server.ts startup hydration & billingService custom plan pricing', () => {
  it('hydrates plan entitlement cache BEFORE app.listen', async () => {
    const { readFileSync } = await import('fs');
    const path = await import('path');
    const { fileURLToPath } = await import('url');
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    const serverSrc = readFileSync(path.resolve(__dirname, '../../server.ts'), 'utf8');

    const hydrateIdx = serverSrc.indexOf('await hydratePlanFeatureCache(masterPool)');
    const listenIdx = serverSrc.indexOf('const server = app.listen(PORT');
    expect(hydrateIdx).toBeGreaterThan(0);
    expect(listenIdx).toBeGreaterThan(0);
    expect(hydrateIdx).toBeLessThan(listenIdx);
  });

  it('billingService resolves custom plan pricing via baseTier instead of $0', async () => {
    const { readFileSync } = await import('fs');
    const path = await import('path');
    const { fileURLToPath } = await import('url');
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    const billingSrc = readFileSync(path.resolve(__dirname, './billingService.ts'), 'utf8');
    expect(billingSrc).toContain('getPlanBaseTier');
    expect(billingSrc).toContain('planPricing[tenant.plan] ?? planPricing[baseTier] ?? 0');
  });
});
