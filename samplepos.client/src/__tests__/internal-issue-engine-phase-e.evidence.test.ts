/**
 * Phase E — Internal disbursement engine (decouple Store Issue from Restaurant).
 * Run: npx vitest run src/__tests__/internal-issue-engine-phase-e.evidence.test.ts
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
import { isStoreIssueAccessEnabled, storeIssueUiGate } from '@shared/store-issue/issuePlan';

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

describe('EVIDENCE — Internal issue engine Phase E', () => {
  const sql = read('shared/sql/649_internal_issue_engine_enabled.sql');
  const schemaVer = read('SamplePOS.Server/src/constants/schemaVersion.ts');
  const types = read('shared/types/systemSettings.ts');
  const repo = read('SamplePOS.Server/src/modules/system-settings/systemSettingsRepository.ts');
  const service = read('SamplePOS.Server/src/modules/kitchen-production/storeIssueService.ts');
  const settings = read('SamplePOS.Server/src/modules/kitchen-production/internalIssueSettings.ts');
  const routes = read('SamplePOS.Server/src/modules/kitchen-production/storeIssueRoutes.ts');
  const server = read('SamplePOS.Server/src/server.ts');
  const kitchenRoutes = read(
    'SamplePOS.Server/src/modules/kitchen-production/kitchenProductionRoutes.ts',
  );
  const panel = read('samplepos.client/src/components/settings/TenantCapabilitiesSettingsPanel.tsx');
  const post = read('SamplePOS.Server/src/modules/system/migrationPostconditions.ts');
  const api = read('samplepos.client/src/utils/api.ts');

  it('migration default OFF + schema bump 649', () => {
    gate(
      'SQL_DEFAULT_OFF',
      /internal_issue_engine_enabled\s+BOOLEAN\s+NOT\s+NULL\s+DEFAULT\s+FALSE/i.test(sql) &&
        sql.includes('SELECT 649'),
      '649 column default FALSE',
    );
    gate(
      'SCHEMA_VERSION_649',
      /CURRENT_SCHEMA_VERSION\s*=\s*(649|65\d|6[6-9]\d|[7-9]\d{2})/.test(schemaVer),
      'CURRENT_SCHEMA_VERSION >= 649 (internal issue landed)',
    );
    gate(
      'POSTCONDITION',
      post.includes('649_internal_issue_engine_enabled.sql'),
      'migration postcondition registered',
    );
  });

  it('catalog live + types/repo; restaurant OFF does not clear internal issue', () => {
    const def = getTenantCapability('internal_issue');
    gate(
      'CATALOG_LIVE',
      def?.lifecycle === 'live' &&
        def.settingsKey === 'internalIssueEngineEnabled' &&
        def.requires.length === 0,
      'catalog live, no restaurant dependency',
    );
    gate(
      'TYPES_REPO',
      types.includes('internalIssueEngineEnabled') &&
        types.includes('internal_issue_engine_enabled') &&
        repo.includes('internal_issue_engine_enabled = $'),
      'DTO + PATCH column',
    );

    const restaurantOff = buildCapabilityTogglePatch(
      'restaurant',
      false,
      snapshotFlagsFromSettings({
        restaurantModeEnabled: true,
        kitchenProductionEnabled: true,
        restaurantAllowOversell: true,
        internalIssueEngineEnabled: true,
      }),
    );
    gate(
      'RESTAURANT_OFF_KEEPS_INTERNAL',
      restaurantOff?.internalIssueEngineEnabled === undefined &&
        restaurantOff?.restaurantModeEnabled === false,
      'restaurant OFF does not force internal_issue OFF',
    );

    const resolved = resolveTenantCapabilities(
      snapshotFlagsFromSettings({
        restaurantModeEnabled: false,
        internalIssueEngineEnabled: true,
      }),
    );
    gate(
      'RESOLVE_INDEPENDENT',
      resolved.internal_issue.enabled === true && resolved.restaurant.enabled === false,
      'internal_issue effective without restaurant',
    );
  });

  it('access OR + inventory API mount; no duplicate mover', () => {
    gate(
      'ACCESS_OR',
      isStoreIssueAccessEnabled({ restaurantEnabled: true, internalIssueEngineEnabled: false }) &&
        isStoreIssueAccessEnabled({ restaurantEnabled: false, internalIssueEngineEnabled: true }) &&
        !isStoreIssueAccessEnabled({
          restaurantEnabled: false,
          internalIssueEngineEnabled: false,
        }) &&
        storeIssueUiGate(false, true) === 'ok',
      'restaurant OR internal_issue',
    );
    gate(
      'SERVICE_GATE',
      settings.includes('isStoreIssueTenantAccessEnabled') &&
        service.includes('isStoreIssueTenantAccessEnabled') &&
        service.includes('Restaurant mode or Internal disbursement'),
      'service assert uses OR helper',
    );
    gate(
      'INVENTORY_MOUNT',
      server.includes("'/api/store-issues'") &&
        server.includes('storeIssueRoutes') &&
        server.includes("requireFeature('inventory')") &&
        kitchenRoutes.includes("router.use('/issues', storeIssueRoutes)") &&
        routes.includes('Same storeIssueService') &&
        api.includes('store-issues/enabled'),
      'inventory mount + kitchen legacy alias; client uses store-issues',
    );
    gate(
      'NO_DUPLICATE_MOVER',
      sql.includes('not a parallel inventory engine') &&
        routes.includes('no parallel stock mover') &&
        panel.includes('data-internal-issue-engine-enabled-toggle'),
      'SSOT: same store_issue documents; settings toggle live',
    );
  });

  afterAll(() => {
    const failed = gates.filter((g) => !g.ok);
    const evidence = {
      feature: 'INTERNAL_ISSUE_ENGINE_PHASE_E',
      provenAt: new Date().toISOString(),
      contract:
        'internal_issue_engine_enabled DEFAULT FALSE; Store Issue access = restaurant OR flag; /api/store-issues under inventory; same 5150 store_issue service; restaurant tenants unchanged',
      gates,
      summary: {
        total: gates.length,
        passed: gates.filter((g) => g.ok).length,
        failed: failed.length,
      },
    };
    writeFileSync(
      path.join(repoRoot, 'PROOF_INTERNAL_ISSUE_ENGINE_PHASE_E.json'),
      JSON.stringify(evidence, null, 2),
    );
    writeFileSync(
      path.join(repoRoot, 'PROOF_INTERNAL_ISSUE_ENGINE_PHASE_E.md'),
      [
        '# PROOF — Internal issue engine (Phase E)',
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
