/**
 * Behavioral proof: Tenant plan resilience & no false FREE-plan lockouts.
 *
 * Covers the production bug where Henber (ENTERPRISE) and Blis (PROFESSIONAL)
 * were shown "not included in your current FREE plan" when GET /api/tenant/config
 * failed once on boot (offline PWA launch, 502 deploy restart, or nginx 503 burst).
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { TenantConfig } from '../../../shared/types/tenantConfig';
import {
  REPORT_NONE_SENTINEL,
  SETTING_NONE_SENTINEL,
  entitlementsForEditor,
} from '@shared/capabilities';
import {
  TenantProvider,
  getTenantConfigCacheKey,
  isValidTenantConfig,
} from '../contexts/TenantContext';
import { FeatureGate } from '../components/auth/FeatureGate';
import { ReportFeatureGate } from '../components/auth/ReportFeatureGate';

const root = path.resolve(__dirname, '../../..');

function makeTenantConfig(overrides: Partial<TenantConfig>): TenantConfig {
  return {
    tenantId: 't-1',
    slug: 'henber',
    name: 'henber-pharmacy',
    plan: 'ENTERPRISE',
    planBaseTier: 'ENTERPRISE',
    planFeatures: ['pos', 'inventory', 'customers', 'sales', 'reports', 'restaurant'],
    currency: {
      code: 'UGX',
      symbol: 'UGX',
      name: 'Ugandan Shillings',
      decimals: 2,
      thousandsSeparator: ',',
      decimalSeparator: '.',
      symbolPosition: 'before',
    },
    branding: {
      companyName: 'SMART ERP',
      companyAddress: '',
      companyPhone: '',
      companyEmail: '',
      logoUrl: null,
      primaryColor: '#2563eb',
      secondaryColor: '#10b981',
      footerText: '',
    },
    locale: {
      country: 'UG',
      timezone: 'Africa/Kampala',
      dateFormat: 'YYYY-MM-DD',
      timeFormat: 'HH:mm',
    },
    tax: { enabled: true, defaultRate: 18, name: 'VAT', inclusive: false },
    features: {
      pharmacy_mode: false,
      restaurant_mode: false,
      sales_targets: false,
      offline_pos: true,
      credit_sales: true,
      quotations: true,
      purchase_orders: true,
      multi_currency: false,
      barcode_scanner: true,
    },
    ...overrides,
  };
}

function mockBrowserHost(host: string) {
  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear(),
  };
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      location: { host },
      localStorage: storage,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      history: { back: vi.fn() },
    },
  });
  return { store, storage };
}

describe('Tenant plan resilience (no false FREE plan lockouts)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    // Clean up mocked window
    // @ts-expect-error test cleanup
    delete globalThis.window;
  });

  it('validates TenantConfig payloads strictly and scopes cache keys per host', () => {
    mockBrowserHost('henber.wizarddigital-inv.com');
    const henberKey = getTenantConfigCacheKey();
    mockBrowserHost('blis.wizarddigital-inv.com');
    const blisKey = getTenantConfigCacheKey();

    expect(henberKey).not.toBe(blisKey);
    expect(henberKey).toContain('henber.wizarddigital-inv.com');
    expect(blisKey).toContain('blis.wizarddigital-inv.com');

    expect(isValidTenantConfig(makeTenantConfig({}))).toBe(true);
    expect(isValidTenantConfig(null)).toBe(false);
    expect(isValidTenantConfig({ tenantId: '1', slug: 'x', plan: 'FREE', planFeatures: [] })).toBe(
      false,
    );
  });

  it('Henber (ENTERPRISE) cached config immediately unlocks Inventory on offline/PWA boot', () => {
    const { storage } = mockBrowserHost('henber.wizarddigital-inv.com');
    const henberConfig = makeTenantConfig({
      slug: 'henber',
      name: 'henber-pharmacy',
      plan: 'ENTERPRISE',
      planFeatures: ['pos', 'inventory', 'customers', 'reports'],
    });
    storage.setItem(getTenantConfigCacheKey(), JSON.stringify(henberConfig));

    const html = renderToStaticMarkup(
      React.createElement(TenantProvider, {
        children: React.createElement(FeatureGate, {
          feature: 'inventory',
          children: React.createElement('div', null, 'HENBER_INVENTORY_OK'),
        }),
      }),
    );

    expect(html).toContain('HENBER_INVENTORY_OK');
    expect(html).not.toContain('FREE');
    expect(html).not.toContain('Module Not Available');
  });

  it('Blis (PROFESSIONAL) cached config immediately unlocks Restaurant on offline/PWA boot', () => {
    const { storage } = mockBrowserHost('blis.wizarddigital-inv.com');
    const blisConfig = makeTenantConfig({
      slug: 'blis',
      name: 'blis',
      plan: 'PROFESSIONAL',
      planBaseTier: 'PROFESSIONAL',
      planFeatures: ['pos', 'inventory', 'restaurant', 'reports'],
    });
    storage.setItem(getTenantConfigCacheKey(), JSON.stringify(blisConfig));

    const html = renderToStaticMarkup(
      React.createElement(TenantProvider, {
        children: React.createElement(FeatureGate, {
          feature: 'restaurant',
          children: React.createElement('div', null, 'BLIS_RESTAURANT_OK'),
        }),
      }),
    );

    expect(html).toContain('BLIS_RESTAURANT_OK');
    expect(html).not.toContain('FREE');
  });

  it('verified custom plan (INVENTORY_STORE) denies non-entitled module with its real plan name', () => {
    const { storage } = mockBrowserHost('jrs.wizarddigital-inv.com');
    const jrsConfig = makeTenantConfig({
      slug: 'jrs',
      name: 'JRS',
      plan: 'INVENTORY_STORE',
      planBaseTier: 'PROFESSIONAL',
      planFeatures: ['pos', 'inventory', 'suppliers', 'purchase_orders', 'reports'],
    });
    storage.setItem(getTenantConfigCacheKey(), JSON.stringify(jrsConfig));

    const invHtml = renderToStaticMarkup(
      React.createElement(TenantProvider, {
        children: React.createElement(FeatureGate, {
          feature: 'inventory',
          children: React.createElement('div', null, 'JRS_INVENTORY_OK'),
        }),
      }),
    );
    expect(invHtml).toContain('JRS_INVENTORY_OK');

    const restHtml = renderToStaticMarkup(
      React.createElement(TenantProvider, {
        children: React.createElement(FeatureGate, {
          feature: 'restaurant',
          children: React.createElement('div', null, 'SHOULD_NOT_RENDER'),
        }),
      }),
    );
    expect(restHtml).not.toContain('SHOULD_NOT_RENDER');
    expect(restHtml).toContain('Module Not Available');
    expect(restHtml).toContain('INVENTORY_STORE');
    expect(restHtml).not.toContain('FREE');
  });

  it('FeatureGate and ReportFeatureGate handle configStatus="error" with Retry instead of fake FREE', () => {
    const fgSrc = readFileSync(
      path.join(root, 'samplepos.client/src/components/auth/FeatureGate.tsx'),
      'utf8',
    );
    const rgSrc = readFileSync(
      path.join(root, 'samplepos.client/src/components/auth/ReportFeatureGate.tsx'),
      'utf8',
    );
    const ctxSrc = readFileSync(
      path.join(root, 'samplepos.client/src/contexts/TenantContext.tsx'),
      'utf8',
    );
    const swSrc = readFileSync(path.join(root, 'samplepos.client/public/sw.js'), 'utf8');

    expect(fgSrc).toContain("configStatus === 'error'");
    expect(fgSrc).toContain('Unable to Verify Plan');
    expect(fgSrc).toContain('refreshConfig');

    expect(rgSrc).toContain("configStatus === 'error'");
    expect(rgSrc).toContain('Unable to verify plan');
    expect(rgSrc).toContain('refreshConfig');

    // Auto recovery triggers in TenantContext
    expect(ctxSrc).toContain("window.addEventListener('online'");
    expect(ctxSrc).toContain("window.addEventListener('auth-changed'");
    // Tab resume via the single visibility SSOT (session resume coordinator).
    expect(ctxSrc).toContain("registerSessionResume(handleResume, { phase: 'after' })");
    expect(ctxSrc).not.toContain("document.addEventListener('visibilitychange'");
    expect(ctxSrc).toContain('RETRY_DELAYS_MS');

    // Service Worker caches /api/tenant/config for offline PWA boots
    expect(swSrc).toContain("'/api/tenant/config'");
  });

  it('entitlementsForEditor preserves explicit report._none and setting._none sentinels', () => {
    const withSettingNone = entitlementsForEditor(
      ['pos', 'inventory', SETTING_NONE_SENTINEL],
      'PROFESSIONAL',
    );
    expect(withSettingNone.some((e) => e.startsWith('setting.'))).toBe(false);

    const withReportNone = entitlementsForEditor(
      ['pos', 'reports', REPORT_NONE_SENTINEL],
      'PROFESSIONAL',
    );
    expect(withReportNone.some((e) => e.startsWith('report.'))).toBe(false);

    // Without sentinels and without explicit rows, defaults still expand
    const withDefaults = entitlementsForEditor(['pos', 'reports'], 'PROFESSIONAL');
    expect(withDefaults.some((e) => e.startsWith('report.'))).toBe(true);
    expect(withDefaults.some((e) => e.startsWith('setting.'))).toBe(true);
  });

  it('ReportFeatureGate renders children immediately for cached ENTERPRISE plan', () => {
    const { storage } = mockBrowserHost('henber.wizarddigital-inv.com');
    storage.setItem(
      getTenantConfigCacheKey(),
      JSON.stringify(
        makeTenantConfig({
          plan: 'ENTERPRISE',
          planBaseTier: 'ENTERPRISE',
          planFeatures: ['pos', 'reports', 'inventory'],
        }),
      ),
    );
    const html = renderToStaticMarkup(
      React.createElement(TenantProvider, {
        children: React.createElement(ReportFeatureGate, {
          path: '/reports/inventory/valuation',
          children: React.createElement('div', null, 'REPORT_ALLOWED'),
        }),
      }),
    );
    expect(html).toContain('REPORT_ALLOWED');
  });
});
