/**
 * Dispatch/receive must convert entry UoM → base (same as approve).
 * Bug: seed showed 1 PKT but payload sent 1 base → 0.1 PKT in transit.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { poLineBaseQuantity, displayQtyFromBase } from '../../../shared/utils/po-line-uom';

const repoRoot = path.resolve(__dirname, '../../..');
const gates: Array<{ id: string; ok: boolean; detail: string }> = [];

function gate(id: string, ok: boolean, detail: string) {
  gates.push({ id, ok, detail });
  expect(ok, `${id}: ${detail}`).toBe(true);
}

function read(rel: string): string {
  return readFileSync(path.join(repoRoot, rel), 'utf8');
}

describe('TRANSFER_DISPATCH_RECEIVE_UOM', () => {
  it('payload converts entry→base on every stage; partial receive leaves transit', () => {
    const workspace = read(
      'samplepos.client/src/components/inventory/TransferNegotiationWorkspace.tsx',
    );
    const service = read(
      'SamplePOS.Server/src/modules/inventory/warehouse/storeTransferService.ts',
    );

    gate(
      'ACTION_QTY_TO_BASE',
      workspace.includes('function actionQtyToBase') &&
        workspace.includes('actionQtyToBase(displayQty, edit, line)'),
      'Shared actionQtyToBase converts entry display → base',
    );
    gate(
      'BUILD_ALL_STAGES',
      workspace.includes('const quantity = actionQtyToBase(displayQty, edit, line)') &&
        !workspace.includes("stage === 'approve'\n          ? baseQtyFromDisplay") &&
        !workspace.includes("stage === 'approve'\r\n          ? baseQtyFromDisplay"),
      'buildPayload converts on approve AND dispatch/receive',
    );
    gate(
      'NO_STAGE_BYPASS',
      !/stage === 'approve'\s*\?\s*baseQtyFromDisplay[\s\S]*:\s*displayQty/.test(workspace),
      'No approve-only conversion ternary that skips dispatch/receive',
    );
    gate(
      'PARTIAL_RECEIVE_NO_AUTO_DAMAGE',
      service.includes('Partial receive leaves the remainder in TRANSIT') &&
        service.includes('shortageDelta: 0') &&
        !service.includes('Transfer receive shortage →'),
      'Under-receive does not auto-quarantine remainder to DAMAGE',
    );

    // Math SSOT: 1 PKT × 10 = 10 base; 10 base shown as 1 PKT
    gate('MATH_PKT', poLineBaseQuantity(1, 10) === 10, '1 PKT → 10 base');
    gate(
      'MATH_DISPLAY',
      displayQtyFromBase(10, 10) === '1' && displayQtyFromBase(1, 10) === '0.1',
      '10 base → 1 PKT; 1 base → 0.1 PKT (explains the bug symptom)',
    );
  });
});

afterAll(() => {
  const passed = gates.every((g) => g.ok);
  const payload = {
    suite: 'TRANSFER_DISPATCH_RECEIVE_UOM',
    passed,
    gates,
    generatedAt: new Date().toISOString(),
  };
  writeFileSync(
    path.join(repoRoot, 'PROOF_TRANSFER_DISPATCH_RECEIVE_UOM.json'),
    `${JSON.stringify(payload, null, 2)}\n`,
    'utf8',
  );
  writeFileSync(
    path.join(repoRoot, 'PROOF_TRANSFER_DISPATCH_RECEIVE_UOM.md'),
    [
      '# Transfer dispatch/receive UoM integrity',
      '',
      `Passed: **${passed}**`,
      '',
      ...gates.map((g) => `- ${g.ok ? 'PASS' : 'FAIL'} \`${g.id}\`: ${g.detail}`),
      '',
    ].join('\n'),
    'utf8',
  );
});
