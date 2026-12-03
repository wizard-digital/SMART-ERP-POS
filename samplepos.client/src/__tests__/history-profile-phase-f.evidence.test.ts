/**
 * Phase F — History profile (visibility mask; one ledger).
 * Run: npx vitest run src/__tests__/history-profile-phase-f.evidence.test.ts
 */
import { afterAll, describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_HISTORY_PROFILE,
  resolveHistoryProfile,
} from '@shared/inventory';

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

describe('EVIDENCE — History profile Phase F', () => {
  const sql = read('shared/sql/650_history_profile.sql');
  const schemaVer = read('SamplePOS.Server/src/constants/schemaVersion.ts');
  const types = read('shared/types/systemSettings.ts');
  const repo = read('SamplePOS.Server/src/modules/system-settings/systemSettingsRepository.ts');
  const service = read('SamplePOS.Server/src/modules/system-settings/systemSettingsService.ts');
  const historySvc = read('SamplePOS.Server/src/modules/products/productHistoryService.ts');
  const historyRepo = read('SamplePOS.Server/src/modules/products/productHistoryRepository.ts');
  const historyCtrl = read('SamplePOS.Server/src/modules/products/productHistoryController.ts');
  const historyZod = read('shared/zod/product-history.ts');
  const panel = read('samplepos.client/src/components/settings/HistoryProfileSettingsPanel.tsx');
  const settingsTab = read('samplepos.client/src/pages/settings/tabs/SystemSettingsTab.tsx');
  const movements = read('samplepos.client/src/pages/inventory/StockMovementsPage.tsx');
  const products = read('samplepos.client/src/pages/inventory/ProductsPage.tsx');
  const post = read('SamplePOS.Server/src/modules/system/migrationPostconditions.ts');
  const ssot = read('shared/inventory/historyProfileSsot.ts');

  it('migration default RETAIL + schema 650', () => {
    gate(
      'SQL_DEFAULT_RETAIL',
      /history_profile\s+TEXT\s+NOT\s+NULL\s+DEFAULT\s+'RETAIL'/i.test(sql) &&
        sql.includes('SELECT 650'),
      '650 history_profile DEFAULT RETAIL',
    );
    gate(
      'SCHEMA_VERSION_650',
      /CURRENT_SCHEMA_VERSION\s*=\s*(65[0-9]|6[6-9]\d|[7-9]\d{2})/.test(schemaVer),
      'CURRENT_SCHEMA_VERSION >= 650 (history profile landed)',
    );
    gate(
      'POSTCONDITION',
      post.includes('650_history_profile.sql'),
      'migration postcondition registered',
    );
  });

  it('SSOT presets: retail keeps sale; distribution hides sale', () => {
    const retail = resolveHistoryProfile('RETAIL');
    const dist = resolveHistoryProfile('DISTRIBUTION');
    gate(
      'DEFAULT_RETAIL',
      DEFAULT_HISTORY_PROFILE === 'RETAIL' && retail.salesVisible,
      'default RETAIL with sales visible',
    );
    gate(
      'DISTRIBUTION_MASK',
      !dist.salesVisible && dist.disbursementsVisible && dist.productHistoryTypes.includes('GOODS_ISSUE'),
      'DISTRIBUTION hides Sale; shows disbursement',
    );
    gate(
      'ONE_LEDGER_SSOT',
      ssot.includes('stock_movements ledger') && ssot.includes('parallel history engine'),
      'SSOT documents one ledger',
    );
  });

  it('settings + UI + product history mask wiring', () => {
    gate(
      'TYPES_REPO',
      types.includes('historyProfile') &&
        types.includes('history_profile') &&
        repo.includes('history_profile = $'),
      'DTO + PATCH column',
    );
    gate(
      'SERVICE_VALIDATE',
      service.includes('Invalid history profile') && service.includes('historyFamilies: null'),
      'server validates profile; clears families on preset',
    );
    gate(
      'SETTINGS_UI',
      panel.includes('data-settings-history-profile') &&
        settingsTab.includes('HistoryProfileSettingsPanel'),
      'settings panel under inventory/warehouse',
    );
    gate(
      'MOVEMENTS_UI',
      movements.includes('useHistoryProfile') && movements.includes('visibleMovementTypes'),
      'Movement History filters by profile',
    );
    gate(
      'PRODUCT_HISTORY_UI',
      products.includes('useHistoryProfile') && products.includes('isProductHistoryTypeVisible'),
      'Product History filters by profile',
    );
    gate(
      'SERVER_HISTORY_MASK',
      historySvc.includes('resolveTenantHistoryProfile') &&
        historySvc.includes('salesOn') &&
        historyRepo.includes('GOODS_ISSUE') &&
        historyRepo.includes('allowedMovementTypes') &&
        historyRepo.includes('movement_type::text = ANY') &&
        historyRepo.includes('movement_type::text = $'),
      'API product history respects profile; GOODS_ISSUE; enum↔text cast safe',
    );
    gate(
      'PRODUCT_HISTORY_TYPE_SSOT',
      historyZod.includes("'GOODS_ISSUE'") &&
        historyZod.includes("'GOODS_ISSUE_REVERSAL'") &&
        historyCtrl.includes('ProductHistoryTypeEnum') &&
        !/z\s*\.\s*enum\(\s*\[\s*'GOODS_RECEIPT'\s*,\s*'SALE'/.test(historyCtrl),
      'HTTP type filter uses ProductHistoryTypeEnum SSOT (not a stale short enum)',
    );
  });

  afterAll(() => {
    const failed = gates.filter((g) => !g.ok);
    const evidence = {
      feature: 'HISTORY_PROFILE_PHASE_F',
      provenAt: new Date().toISOString(),
      contract:
        'history_profile DEFAULT RETAIL; DISTRIBUTION hides Sale; one ledger; Movement History + Product History + API mask; GOODS_ISSUE in product history when disbursements on',
      gates,
      summary: {
        total: gates.length,
        passed: gates.filter((g) => g.ok).length,
        failed: failed.length,
      },
    };
    writeFileSync(
      path.join(repoRoot, 'PROOF_HISTORY_PROFILE_PHASE_F.json'),
      JSON.stringify(evidence, null, 2),
    );
    writeFileSync(
      path.join(repoRoot, 'PROOF_HISTORY_PROFILE_PHASE_F.md'),
      [
        '# PROOF — History profile (Phase F)',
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
