/**
 * Phase A — Tenant capability catalog SSOT (modules & engines).
 * Run: npx vitest run src/__tests__/tenant-capability-catalog.evidence.test.ts
 */
import { afterAll, describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  TENANT_CAPABILITY_CATALOG,
  buildCapabilityTogglePatch,
  listTenantCapabilities,
  resolveTenantCapabilities,
  snapshotFlagsFromSettings,
} from '@shared/capabilities';

const repoRoot = path.resolve(__dirname, '../../..');

type Gate = { id: string; ok: boolean; detail: string };
const gates: Gate[] = [];

function gate(id: string, ok: boolean, detail: string): void {
  gates.push({ id, ok, detail });
  expect({ id, ok, detail }).toEqual({ id, ok: true, detail });
}

function read(rel: string): string {
  return readFileSync(path.join(repoRoot, rel), 'utf8');
}

describe('EVIDENCE — Tenant capability catalog Phase A', () => {
  const settingsTab = read('samplepos.client/src/pages/settings/tabs/SystemSettingsTab.tsx');
  const panel = read('samplepos.client/src/components/settings/TenantCapabilitiesSettingsPanel.tsx');
  const catalogSrc = read('shared/capabilities/tenantCapabilityCatalog.ts');
  const types = read('shared/types/systemSettings.ts');

  it('catalog SSOT: unique ids, parent-before-child, planned requisition', () => {
    const ids = TENANT_CAPABILITY_CATALOG.map((c) => c.id);
    gate('UNIQUE_IDS', new Set(ids).size === ids.length, 'no duplicate capability ids');

    const seen = new Set<string>();
    let depsOk = true;
    for (const c of TENANT_CAPABILITY_CATALOG) {
      for (const req of c.requires) {
        if (!seen.has(req)) depsOk = false;
      }
      seen.add(c.id);
    }
    gate('DEPS_ORDER', depsOk, 'requires[] parents appear earlier in catalog');

    const requisition = TENANT_CAPABILITY_CATALOG.find((c) => c.id === 'requisition');
    gate(
      'REQUISITION_LIVE_MULTISTORE_DEP',
      requisition?.lifecycle === 'live' &&
        requisition.settingsKey === 'requisitionEngineEnabled' &&
        requisition.requires.includes('multistore'),
      'requisition is live on requisitionEngineEnabled and requires multistore — no duplicate stock engine',
    );

    gate(
      'MULTISTORE_WAREHOUSE_PANEL',
      TENANT_CAPABILITY_CATALOG.find((c) => c.id === 'multistore')?.settingsPanel === 'warehouse',
      'multistore toggle not duplicated in optional_modules panel',
    );
  });

  it('live settingsKeys exist on SystemSettings type', () => {
    for (const c of TENANT_CAPABILITY_CATALOG) {
      if (c.lifecycle !== 'live' || !c.settingsKey) continue;
      gate(
        `TYPE_${c.settingsKey}`,
        types.includes(`${c.settingsKey}:`) || types.includes(`${c.settingsKey}?:`),
        `${c.settingsKey} present on systemSettings types`,
      );
    }
  });

  it('resolve + cascade match expert rules', () => {
    const kitchenBlocked = resolveTenantCapabilities(
      snapshotFlagsFromSettings({
        restaurantModeEnabled: false,
        kitchenProductionEnabled: true,
      }),
    );
    gate(
      'KITCHEN_NEEDS_RESTAURANT',
      kitchenBlocked.kitchen_production.enabled === false &&
        kitchenBlocked.kitchen_production.missingRequires.includes('restaurant'),
      'kitchen effective off when restaurant off',
    );

    const cascade = buildCapabilityTogglePatch(
      'restaurant',
      false,
      snapshotFlagsFromSettings({
        restaurantModeEnabled: true,
        kitchenProductionEnabled: true,
        restaurantAllowOversell: true,
      }),
    );
    gate(
      'RESTAURANT_OFF_CASCADE',
      cascade?.restaurantModeEnabled === false &&
        cascade.kitchenProductionEnabled === false &&
        cascade.restaurantAllowOversell === false,
      'restaurant OFF clears kitchen + oversell in one patch',
    );

    gate(
      'REQUISITION_NEEDS_MULTISTORE_PATCH',
      buildCapabilityTogglePatch(
        'requisition',
        true,
        snapshotFlagsFromSettings({ isMultistoreEnabled: false }),
      ) === null,
      'cannot enable requisition while multistore off',
    );
  });

  it('settings UI wires catalog panel once (no duplicate optional modules block)', () => {
    gate(
      'PANEL_IMPORTED',
      settingsTab.includes('TenantCapabilitiesSettingsPanel') &&
        settingsTab.includes('<TenantCapabilitiesSettingsPanel'),
      'SystemSettingsTab mounts catalog panel',
    );
    gate(
      'NO_INLINE_OPTIONAL_DUPLICATE',
      !settingsTab.includes('data-settings-optional-modules="true"') &&
        panel.includes('data-settings-optional-modules="true"'),
      'optional modules marker lives only on catalog panel',
    );
    gate(
      'PANEL_USES_CATALOG',
      panel.includes('listTenantCapabilities') &&
        panel.includes("settingsPanel: 'optional_modules'") &&
        panel.includes('buildCapabilityTogglePatch'),
      'panel reads catalog SSOT for toggles',
    );
    gate(
      'REQUISITION_TOGGLE_VISIBLE',
      listTenantCapabilities({ settingsPanel: 'optional_modules' }).some(
        (c) => c.id === 'requisition' && c.lifecycle === 'live',
      ) && panel.includes('data-requisition-engine-enabled-toggle'),
      'requisition live toggle in settings catalog panel',
    );
    gate(
      'CATALOG_DOC',
      catalogSrc.includes('Do not invent parallel stock movers') &&
        catalogSrc.includes('settingsKey'),
      'catalog documents no-duplicate rule',
    );
  });

  afterAll(() => {
    const failed = gates.filter((g) => !g.ok);
    const evidence = {
      feature: 'TENANT_CAPABILITY_CATALOG_PHASE_A',
      provenAt: new Date().toISOString(),
      contract:
        'Shared capability catalog SSOT; live flags map to existing system_settings; planned requisition requires multistore; Settings panel catalog-driven; no duplicate multistore toggle',
      gates,
      summary: {
        total: gates.length,
        passed: gates.filter((g) => g.ok).length,
        failed: failed.length,
      },
    };
    writeFileSync(
      path.join(repoRoot, 'PROOF_TENANT_CAPABILITY_CATALOG_PHASE_A.json'),
      JSON.stringify(evidence, null, 2),
    );
    writeFileSync(
      path.join(repoRoot, 'PROOF_TENANT_CAPABILITY_CATALOG_PHASE_A.md'),
      [
        '# PROOF — Tenant capability catalog (Phase A)',
        '',
        evidence.contract,
        '',
        `Proven at: ${evidence.provenAt}`,
        '',
        ...gates.map((g) => `- ${g.ok ? 'PASS' : 'FAIL'} \`${g.id}\`: ${g.detail}`),
        '',
      ].join('\n'),
    );
  });
});
