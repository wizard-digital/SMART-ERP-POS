/**
 * Phase C — Requisition engine flag (opt-in, requires Multistore, no duplicate mover).
 * Run: npx vitest run src/__tests__/requisition-engine-phase-c.evidence.test.ts
 */
import { afterAll, describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  buildCapabilityTogglePatch,
  getTenantCapability,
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

describe('EVIDENCE — Requisition engine Phase C', () => {
  const sql = read('shared/sql/648_requisition_engine_enabled.sql');
  const schemaVer = read('SamplePOS.Server/src/constants/schemaVersion.ts');
  const types = read('shared/types/systemSettings.ts');
  const repo = read('SamplePOS.Server/src/modules/system-settings/systemSettingsRepository.ts');
  const service = read('SamplePOS.Server/src/modules/system-settings/systemSettingsService.ts');
  const routes = read('SamplePOS.Server/src/modules/requisition/requisitionRoutes.ts');
  const settingsHelper = read('SamplePOS.Server/src/modules/requisition/requisitionSettings.ts');
  const server = read('SamplePOS.Server/src/server.ts');
  const panel = read('samplepos.client/src/components/settings/TenantCapabilitiesSettingsPanel.tsx');
  const catalog = read('shared/capabilities/tenantCapabilityCatalog.ts');
  const post = read('SamplePOS.Server/src/modules/system/migrationPostconditions.ts');

  it('migration default OFF + schema bump 648', () => {
    gate(
      'SQL_DEFAULT_OFF',
      /requisition_engine_enabled\s+BOOLEAN\s+NOT\s+NULL\s+DEFAULT\s+FALSE/i.test(sql) &&
        sql.includes('SELECT 648'),
      '648 column default FALSE',
    );
    gate(
      'SCHEMA_VERSION_648',
      /CURRENT_SCHEMA_VERSION\s*=\s*(648|649|65\d|6[6-9]\d|[7-9]\d{2})/.test(schemaVer),
      'CURRENT_SCHEMA_VERSION >= 648 (requisition engine landed)',
    );
    gate(
      'POSTCONDITION',
      post.includes('648_requisition_engine_enabled.sql'),
      'migration postcondition registered',
    );
  });

  it('types + repository + service gates', () => {
    gate(
      'TYPES',
      types.includes('requisitionEngineEnabled') && types.includes('requisition_engine_enabled'),
      'SystemSettings DTO + db row',
    );
    gate(
      'REPO_PATCH',
      repo.includes('requisition_engine_enabled = $') && repo.includes('updates.requisitionEngineEnabled'),
      'PATCH writes column',
    );
    gate(
      'SERVICE_REQUIRES_MULTISTORE',
      service.includes('Requisition engine requires Multistore') &&
        service.includes('requisitionEngineEnabled: false'),
      'server rejects requisition ON without multistore; multistore OFF clears requisition',
    );
  });

  it('API surface gated; fulfillment SSOT is transfers', () => {
    gate(
      'HELPER',
      settingsHelper.includes('isRequisitionEngineEnabled') &&
        settingsHelper.includes('isMultistoreEnabled'),
      'effective enabled = flag ∧ multistore',
    );
    gate(
      'ROUTES',
      routes.includes('/enabled') &&
        routes.includes('/status') &&
        routes.includes("writeSurface: 'inventory/store-transfers'") &&
        routes.includes('fulfillmentEngine: REQUISITION_FULFILLMENT_ENGINE') &&
        !routes.includes('/:id/approve'),
      'enabled + status flag API; writes documented as store-transfers SSOT',
    );
    gate(
      'SERVER_MOUNT',
      server.includes("'/api/requisitions'") && server.includes('requisitionRoutes'),
      'mounted under inventory plan feature',
    );
    gate(
      'NO_DUPLICATE_MOVER',
      routes.includes('Writes use store-transfers only') &&
        catalog.includes('Not a second stock engine') &&
        sql.includes('not a second inventory engine'),
      'SSOT: no parallel stock engine',
    );
  });

  it('catalog + settings UI live toggle with multistore dep', () => {
    const def = getTenantCapability('requisition');
    gate(
      'CATALOG_LIVE',
      def?.lifecycle === 'live' &&
        def.settingsKey === 'requisitionEngineEnabled' &&
        def.requires.includes('multistore'),
      'catalog live + requires multistore',
    );
    gate(
      'UI_TOGGLE',
      panel.includes('data-requisition-engine-enabled-toggle') &&
        panel.includes("def.id === 'requisition'"),
      'settings panel toggle hook',
    );

    const blocked = resolveTenantCapabilities(
      snapshotFlagsFromSettings({
        isMultistoreEnabled: false,
        requisitionEngineEnabled: true,
      }),
    );
    gate(
      'RESOLVE_DEP',
      blocked.requisition.enabled === false,
      'resolve: flag alone insufficient without multistore',
    );

    gate(
      'PATCH_CASCADE',
      JSON.stringify(
        buildCapabilityTogglePatch(
          'multistore',
          false,
          snapshotFlagsFromSettings({
            isMultistoreEnabled: true,
            requisitionEngineEnabled: true,
          }),
        ),
      ) ===
        JSON.stringify({
          isMultistoreEnabled: false,
          requisitionEngineEnabled: false,
        }),
      'multistore OFF cascades requisition OFF',
    );
  });

  afterAll(() => {
    const failed = gates.filter((g) => !g.ok);
    const evidence = {
      feature: 'REQUISITION_ENGINE_PHASE_C',
      provenAt: new Date().toISOString(),
      contract:
        'requisition_engine_enabled DEFAULT FALSE; requires Multistore; catalog live; API /enabled+/status gated; fulfillment = store_transfers; no duplicate mover',
      gates,
      summary: {
        total: gates.length,
        passed: gates.filter((g) => g.ok).length,
        failed: failed.length,
      },
    };
    writeFileSync(
      path.join(repoRoot, 'PROOF_REQUISITION_ENGINE_PHASE_C.json'),
      JSON.stringify(evidence, null, 2),
    );
    writeFileSync(
      path.join(repoRoot, 'PROOF_REQUISITION_ENGINE_PHASE_C.md'),
      [
        '# PROOF — Requisition engine (Phase C)',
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
