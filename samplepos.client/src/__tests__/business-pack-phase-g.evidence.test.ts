/**
 * Phase G — Platform business packs (L2/L3 provision defaults).
 * Run: npx vitest run src/__tests__/business-pack-phase-g.evidence.test.ts
 */
import { afterAll, describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  assertBusinessPackAllowedForPlan,
  DEFAULT_TENANT_BUSINESS_PACK,
  resolveTenantBusinessPack,
  TENANT_BUSINESS_PACK_CATALOG,
} from '@shared/capabilities';
import { PLAN_LIMITS } from '@shared/types/tenant';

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

describe('EVIDENCE — Business pack Phase G', () => {
  const sql = read('shared/sql/651_business_pack.sql');
  const schemaVer = read('SamplePOS.Server/src/constants/schemaVersion.ts');
  const types = read('shared/types/systemSettings.ts');
  const tenantTypes = read('shared/types/tenant.ts');
  const zod = read('shared/zod/tenant.ts');
  const repo = read('SamplePOS.Server/src/modules/system-settings/systemSettingsRepository.ts');
  const tenantSvc = read('SamplePOS.Server/src/modules/platform/tenantService.ts');
  const post = read('SamplePOS.Server/src/modules/system/migrationPostconditions.ts');
  const drift = read('SamplePOS.Server/src/modules/system/tenantMigrationDrift.test.ts');
  const ui = read('samplepos.client/src/pages/platform/TenantsPage.tsx');
  const ssot = read('shared/capabilities/tenantBusinessPackSsot.ts');
  const capIndex = read('shared/capabilities/index.ts');

  it('migration default RETAIL_POS + schema 651', () => {
    gate(
      'SQL_DEFAULT_RETAIL_POS',
      /business_pack\s+TEXT\s+NOT\s+NULL\s+DEFAULT\s+'RETAIL_POS'/i.test(sql) &&
        sql.includes('SELECT 651'),
      '651 business_pack DEFAULT RETAIL_POS',
    );
    gate(
      'SCHEMA_VERSION_651',
      /CURRENT_SCHEMA_VERSION\s*=\s*(651|65[2-9]|6[6-9]\d|[7-9]\d{2})/.test(schemaVer),
      'CURRENT_SCHEMA_VERSION >= 651',
    );
    gate(
      'POSTCONDITION',
      post.includes('651_business_pack.sql'),
      'migration postcondition registered',
    );
    gate(
      'DRIFT_ANCHOR',
      drift.includes('651_business_pack.sql') && drift.includes("DEFAULT 'RETAIL_POS'"),
      'tenant migration drift asserts 651',
    );
  });

  it('SSOT packs: retail default; distribution needs inventory + engines', () => {
    const retail = resolveTenantBusinessPack('RETAIL_POS');
    const restaurant = resolveTenantBusinessPack('RESTAURANT');
    const dist = resolveTenantBusinessPack('INVENTORY_DISTRIBUTION');
    gate(
      'DEFAULT_RETAIL_POS',
      DEFAULT_TENANT_BUSINESS_PACK === 'RETAIL_POS' &&
        !retail.settings.isMultistoreEnabled &&
        !retail.settings.restaurantModeEnabled &&
        retail.settings.historyProfile === 'RETAIL',
      'default RETAIL_POS with engines off',
    );
    gate(
      'RESTAURANT_PACK',
      restaurant.settings.restaurantModeEnabled &&
        !restaurant.settings.requisitionEngineEnabled &&
        restaurant.settings.historyProfile === 'RESTAURANT',
      'RESTAURANT pack enables restaurant mode only',
    );
    gate(
      'DISTRIBUTION_PACK',
      dist.settings.isMultistoreEnabled &&
        dist.settings.requisitionEngineEnabled &&
        dist.settings.internalIssueEngineEnabled &&
        !dist.settings.restaurantModeEnabled &&
        dist.settings.historyProfile === 'DISTRIBUTION',
      'DISTRIBUTION: multistore + requisition + internal issue; no restaurant',
    );
    gate(
      'CATALOG_THREE',
      TENANT_BUSINESS_PACK_CATALOG.length === 3 && capIndex.includes('tenantBusinessPackSsot'),
      'three packs exported from capabilities index',
    );

    let blocked = false;
    try {
      assertBusinessPackAllowedForPlan('INVENTORY_DISTRIBUTION', PLAN_LIMITS.FREE.features);
    } catch {
      blocked = true;
    }
    let allowed = true;
    try {
      assertBusinessPackAllowedForPlan('INVENTORY_DISTRIBUTION', PLAN_LIMITS.PROFESSIONAL.features);
    } catch {
      allowed = false;
    }
    let starterBlocked = false;
    try {
      assertBusinessPackAllowedForPlan('INVENTORY_DISTRIBUTION', PLAN_LIMITS.STARTER.features);
    } catch {
      starterBlocked = true;
    }
    gate(
      'PLAN_GATE',
      blocked && starterBlocked && allowed,
      'Distribution blocked on FREE/STARTER; allowed on PROFESSIONAL (inventory+distribution+suppliers)',
    );
  });

  it('provision + UI + types wiring', () => {
    gate(
      'TYPES_REPO',
      types.includes('businessPack') &&
        types.includes('business_pack') &&
        repo.includes('business_pack = $') &&
        tenantTypes.includes('businessPack?') &&
        zod.includes('businessPack') &&
        zod.includes('TenantBusinessPackSchema'),
      'DTO + CreateTenant + PATCH column',
    );
    gate(
      'PROVISION_APPLY',
      tenantSvc.includes('assertBusinessPackAllowedForPlan') &&
        tenantSvc.includes('resolveTenantBusinessPack') &&
        tenantSvc.includes('ensureDefaultNetworkStores') &&
        tenantSvc.includes('historyProfile: pack.settings.historyProfile') &&
        tenantSvc.includes('businessPack,'),
      'provision validates plan, applies pack settings, Multistore bootstrap',
    );
    gate(
      'NO_SECOND_ENGINE',
      ssot.includes('Plan features (L1) still gate APIs') &&
        ssot.includes('overridable in Settings') &&
        !ssot.includes('createJournalEntry'),
      'packs set flags only — no parallel stock/GL path',
    );
    gate(
      'PLATFORM_UI',
      ui.includes('data-platform-business-pack') &&
        ui.includes('TENANT_BUSINESS_PACK_CATALOG') &&
        ui.includes('businessPack'),
      'platform Create Tenant pack picker',
    );
  });

  afterAll(() => {
    const failed = gates.filter((g) => !g.ok);
    const evidence = {
      feature: 'BUSINESS_PACK_PHASE_G',
      provenAt: new Date().toISOString(),
      contract:
        'business_pack DEFAULT RETAIL_POS; three packs (Retail/Restaurant/Distribution); provision applies L2/L3 flags + history; Multistore bootstrap when pack requires; plan feature gate; platform UI picker; Settings remain overridable',
      gates,
      summary: {
        total: gates.length,
        passed: gates.filter((g) => g.ok).length,
        failed: failed.length,
      },
    };
    writeFileSync(
      path.join(repoRoot, 'PROOF_BUSINESS_PACK_PHASE_G.json'),
      JSON.stringify(evidence, null, 2),
    );
    writeFileSync(
      path.join(repoRoot, 'PROOF_BUSINESS_PACK_PHASE_G.md'),
      [
        '# PROOF — Business pack (Phase G)',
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
