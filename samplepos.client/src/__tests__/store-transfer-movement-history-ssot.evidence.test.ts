/**
 * Store transfer → Movement History SSOT.
 * Dispatch/receive must write TRANSFER_OUT/IN with STORE_TRANSFER reference.
 * Run: npx vitest run src/__tests__/store-transfer-movement-history-ssot.evidence.test.ts
 */
import { afterAll, describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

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

describe('EVIDENCE — Store transfer Movement History SSOT', () => {
  const service = read(
    'SamplePOS.Server/src/modules/inventory/warehouse/storeTransferService.ts',
  );
  const movementRepo = read(
    'SamplePOS.Server/src/modules/stock-movements/stockMovementRepository.ts',
  );
  const page = read('samplepos.client/src/pages/inventory/StockMovementsPage.tsx');
  const bridge = read('shared/requisition/requisitionTransferBridgeSsot.ts');
  const history = read('shared/inventory/historyProfileSsot.ts');
  const migration = read('shared/sql/654_store_transfer_movement_history_backfill.sql');
  const schemaVer = read('SamplePOS.Server/src/constants/schemaVersion.ts');

  it('dispatch/receive record TRANSFER_OUT and TRANSFER_IN audit movements', () => {
    gate(
      'RECORD_HELPER',
      service.includes('async function recordTransferLegMovement') &&
        service.includes("referenceType: 'STORE_TRANSFER'") &&
        service.includes("movementType = params.leg === 'DISPATCH' ? 'TRANSFER_OUT' : 'TRANSFER_IN'") &&
        service.includes("postsGl: false"),
      'Helper writes STORE_TRANSFER audit rows without GL',
    );
    gate(
      'WIRED_ON_ALL_LEGS',
      (service.match(/await recordTransferLegMovement\(/g) || []).length === 4 &&
        (service.match(/leg: 'DISPATCH',\r?\n/g) || []).length === 2 &&
        (service.match(/leg: 'RECEIVE',\r?\n/g) || []).length === 2,
      'Immediate + staged dispatch/receive each record a movement leg',
    );
    gate(
      'APPROVE_STILL_NO_STOCK',
      bridge.includes('Approve / reject must not post stock movements') &&
        bridge.includes('REQUISITION_APPROVE_FORBIDDEN_STOCK_TOKENS') &&
        bridge.includes("'TRANSFER_OUT'") &&
        bridge.includes("'TRANSFER_IN'"),
      'Approve remains movement-free; stock only on dispatch/receive',
    );
  });

  it('backfill migration repairs historical transfers and shortage DAMAGE scars', () => {
    gate(
      'MIGRATION_654',
      /CURRENT_SCHEMA_VERSION\s*=\s*(654|65[5-9]|6[6-9]\d|[7-9]\d{2})/.test(schemaVer) &&
        migration.includes("movement_type = 'DAMAGE'") &&
        migration.includes('Transfer receive shortage') &&
        migration.includes("'TRANSFER_OUT'") &&
        migration.includes("'TRANSFER_IN'") &&
        migration.includes('[backfill]') &&
        /INSERT INTO schema_version \(version\) VALUES \(654\)/.test(migration),
      '654 deletes shortage DAMAGE scars, backfills TRANSFER_OUT/IN; schema >= 654',
    );
  });

  it('Movement History list surfaces transfer numbers and transfer types', () => {
    gate(
      'LIST_JOINS_TRANSFER_NUMBER',
      movementRepo.includes('st.transfer_number AS "transferNumber"') &&
        movementRepo.includes(
          "LEFT JOIN store_transfers st ON sm.reference_type = 'STORE_TRANSFER'",
        ) &&
        movementRepo.includes('COALESCE(st.transfer_number,') ,
      'stock_movements list joins store_transfers.transfer_number',
    );
    gate(
      'UI_SHOWS_TRANSFER_NUMBER',
      page.includes('transferNumber?: string') &&
        page.includes("movement.referenceType === 'STORE_TRANSFER' && movement.transferNumber") &&
        page.includes('TRANSFER_OUT:') &&
        page.includes('TRANSFER_IN:'),
      'StockMovementsPage labels Transfer In/Out and shows ST number',
    );
    gate(
      'HISTORY_PROFILE_TRANSFERS_BUCKET',
      history.includes("id: 'transfers'") &&
        history.includes("'TRANSFER_IN'") &&
        history.includes("'TRANSFER_OUT'"),
      'History profile transfers family includes TRANSFER_IN/OUT',
    );
  });

  afterAll(() => {
    const passed = gates.every((g) => g.ok);
    const payload = {
      suite: 'STORE_TRANSFER_MOVEMENT_HISTORY_SSOT',
      passed,
      gates,
      generatedAt: new Date().toISOString(),
    };
    writeFileSync(
      path.join(repoRoot, 'PROOF_STORE_TRANSFER_MOVEMENT_HISTORY_SSOT.json'),
      JSON.stringify(payload, null, 2),
    );
    const md = [
      '# PROOF — Store transfer Movement History SSOT',
      '',
      `- Result: **${passed ? 'PASS' : 'FAIL'}**`,
      `- Generated: ${payload.generatedAt}`,
      '',
      ...gates.map((g) => `- [${g.ok ? 'x' : ' '}] ${g.id}: ${g.detail}`),
      '',
    ].join('\n');
    writeFileSync(path.join(repoRoot, 'PROOF_STORE_TRANSFER_MOVEMENT_HISTORY_SSOT.md'), md);
  });
});
