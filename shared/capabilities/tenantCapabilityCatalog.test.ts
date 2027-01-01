/**
 * Capability catalog SSOT — deps order, live key mapping, resolve/toggle patch.
 * Run from repo: npx vitest run shared/capabilities/tenantCapabilityCatalog.test.ts
 * Or via samplepos.client vitest if shared is included.
 */
import { describe, expect, it } from 'vitest';
import {
  TENANT_CAPABILITY_CATALOG,
  getTenantCapability,
  listTenantCapabilities,
  liveCapabilitySettingsKeys,
} from './tenantCapabilityCatalog.js';
import {
  buildCapabilityTogglePatch,
  isCapabilityEnabled,
  resolveTenantCapabilities,
  snapshotFlagsFromSettings,
} from './resolveTenantCapabilities.js';

describe('TENANT_CAPABILITY_CATALOG SSOT', () => {
  it('has unique ids', () => {
    const ids = TENANT_CAPABILITY_CATALOG.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('lists parents before children (requires already defined)', () => {
    const seen = new Set<string>();
    for (const c of TENANT_CAPABILITY_CATALOG) {
      for (const req of c.requires) {
        expect(seen.has(req)).toBe(true);
      }
      seen.add(c.id);
    }
  });

  it('live capabilities have settingsKey; planned do not', () => {
    for (const c of TENANT_CAPABILITY_CATALOG) {
      if (c.lifecycle === 'live') {
        expect(c.settingsKey).toBeTruthy();
      } else {
        expect(c.settingsKey).toBeNull();
      }
    }
  });

  it('requisition requires multistore and is live on requisitionEngineEnabled', () => {
    const req = getTenantCapability('requisition');
    expect(req?.lifecycle).toBe('live');
    expect(req?.requires).toEqual(['multistore']);
    expect(req?.settingsKey).toBe('requisitionEngineEnabled');
    expect(getTenantCapability('multistore')?.disablesWhenOff).toContain('requisition');
  });

  it('internal_issue is live, independent of restaurant, on internalIssueEngineEnabled', () => {
    const eng = getTenantCapability('internal_issue');
    expect(eng?.lifecycle).toBe('live');
    expect(eng?.requires).toEqual([]);
    expect(eng?.settingsKey).toBe('internalIssueEngineEnabled');
  });

  it('optional_modules panel excludes multistore (warehouse owns that toggle)', () => {
    const panel = listTenantCapabilities({ settingsPanel: 'optional_modules' });
    expect(panel.some((c) => c.id === 'multistore')).toBe(false);
    expect(panel.some((c) => c.id === 'sales_targets')).toBe(true);
    expect(panel.some((c) => c.id === 'multi_price')).toBe(true);
    expect(panel.some((c) => c.id === 'requisition')).toBe(true);
  });

  it('liveCapabilitySettingsKeys lists known system_settings fields', () => {
    const keys = liveCapabilitySettingsKeys();
    expect(keys).toContain('isMultistoreEnabled');
    expect(keys).toContain('salesTargetsEnabled');
    expect(keys).toContain('multiPriceEnabled');
    expect(keys).toContain('restaurantModeEnabled');
  });
});

describe('resolveTenantCapabilities', () => {
  it('multistore off → requisition not effective even if flag on', () => {
    const resolved = resolveTenantCapabilities(
      snapshotFlagsFromSettings({
        isMultistoreEnabled: false,
        requisitionEngineEnabled: true,
      }),
    );
    expect(resolved.multistore.enabled).toBe(false);
    expect(resolved.requisition.flagOn).toBe(true);
    expect(resolved.requisition.enabled).toBe(false);
    expect(resolved.requisition.missingRequires).toContain('multistore');
  });

  it('multistore on + requisition flag → effective', () => {
    const resolved = resolveTenantCapabilities(
      snapshotFlagsFromSettings({
        isMultistoreEnabled: true,
        requisitionEngineEnabled: true,
      }),
    );
    expect(resolved.requisition.enabled).toBe(true);
  });

  it('kitchen requires restaurant effective', () => {
    const off = resolveTenantCapabilities(
      snapshotFlagsFromSettings({
        restaurantModeEnabled: false,
        kitchenProductionEnabled: true,
      }),
    );
    expect(off.kitchen_production.flagOn).toBe(true);
    expect(off.kitchen_production.enabled).toBe(false);
    expect(off.kitchen_production.missingRequires).toContain('restaurant');

    const on = resolveTenantCapabilities(
      snapshotFlagsFromSettings({
        restaurantModeEnabled: true,
        kitchenProductionEnabled: true,
      }),
    );
    expect(on.kitchen_production.enabled).toBe(true);
  });

  it('sales_targets respects flag only', () => {
    expect(
      isCapabilityEnabled(snapshotFlagsFromSettings({ salesTargetsEnabled: true }), 'sales_targets'),
    ).toBe(true);
    expect(
      isCapabilityEnabled(snapshotFlagsFromSettings({ salesTargetsEnabled: false }), 'sales_targets'),
    ).toBe(false);
  });
});

describe('buildCapabilityTogglePatch', () => {
  it('turning restaurant off cascades kitchen + oversell', () => {
    const patch = buildCapabilityTogglePatch(
      'restaurant',
      false,
      snapshotFlagsFromSettings({
        restaurantModeEnabled: true,
        kitchenProductionEnabled: true,
        restaurantAllowOversell: true,
      }),
    );
    expect(patch).toEqual({
      restaurantModeEnabled: false,
      kitchenProductionEnabled: false,
      restaurantAllowOversell: false,
    });
  });

  it('refuses enabling kitchen when restaurant off', () => {
    const patch = buildCapabilityTogglePatch(
      'kitchen_production',
      true,
      snapshotFlagsFromSettings({ restaurantModeEnabled: false }),
    );
    expect(patch).toBeNull();
  });

  it('refuses enabling requisition when multistore off', () => {
    expect(
      buildCapabilityTogglePatch(
        'requisition',
        true,
        snapshotFlagsFromSettings({ isMultistoreEnabled: false }),
      ),
    ).toBeNull();
  });

  it('multistore OFF cascades requisition OFF', () => {
    expect(
      buildCapabilityTogglePatch(
        'multistore',
        false,
        snapshotFlagsFromSettings({
          isMultistoreEnabled: true,
          requisitionEngineEnabled: true,
        }),
      ),
    ).toEqual({
      isMultistoreEnabled: false,
      requisitionEngineEnabled: false,
    });
  });
});
