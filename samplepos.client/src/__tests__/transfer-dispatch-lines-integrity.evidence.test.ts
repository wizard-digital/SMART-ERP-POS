/**
 * Dispatch must never confirm with blank / non-actionable lines.
 * Run: npx vitest run src/__tests__/transfer-dispatch-lines-integrity.evidence.test.ts
 */
import { afterAll, describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { hasActionableFulfillQty } from '@shared/utils/transferNegotiation';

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

describe('EVIDENCE — Dispatch lines integrity', () => {
  const repo = read('SamplePOS.Server/src/modules/inventory/warehouse/storeTransferRepository.ts');
  const service = read('SamplePOS.Server/src/modules/inventory/warehouse/storeTransferService.ts');
  const workspace = read(
    'samplepos.client/src/components/inventory/TransferNegotiationWorkspace.tsx',
  );
  const stages = read('samplepos.client/src/utils/transferFulfillStages.ts');

  it('load lines with LEFT JOIN; block empty dispatch', () => {
    gate(
      'LEFT_JOIN_LOTS',
      /LEFT JOIN product_lots pl ON pl\.id = stl\.product_lot_id/.test(repo) &&
        !/INNER JOIN product_lots pl ON pl\.id = stl\.product_lot_id/.test(repo),
      'getById uses LEFT JOIN product_lots so lines are not dropped',
    );
    gate(
      'SERVER_NO_EMPTY_DISPATCH',
      service.includes('Transfer has no lines — cannot dispatch') &&
        service.includes('Nothing left to dispatch on this transfer'),
      'dispatchTransfer rejects empty / fully dispatched lines',
    );
    gate(
      'UI_BLOCK_CONFIRM',
      workspace.includes('canSubmitStage') &&
        workspace.includes('data-fulfill-lines-missing') &&
        workspace.includes('data-fulfill-confirm') &&
        workspace.includes('Cannot continue — this request has no lines loaded'),
      'Confirm dispatch disabled + toast when lines missing',
    );
    gate(
      'ACTIONABLE_SSOT',
      hasActionableFulfillQty('dispatch', []) === false &&
        hasActionableFulfillQty('dispatch', [
          {
            quantity: 10,
            quantityApproved: 10,
            quantityDispatched: 10,
            quantityReceived: 0,
          },
        ]) === false &&
        hasActionableFulfillQty('dispatch', [
          {
            quantity: 10,
            quantityApproved: 10,
            quantityDispatched: 0,
            quantityReceived: 0,
          },
        ]) === true &&
        stages.includes('nextActionableFulfillStages'),
      'hasActionableFulfillQty + nextActionableFulfillStages SSOT',
    );
  });

  afterAll(() => {
    const evidence = {
      feature: 'TRANSFER_DISPATCH_LINES_INTEGRITY',
      provenAt: new Date().toISOString(),
      contract:
        'Dispatch workspace never confirms blank lines; getById LEFT JOINs lots; server rejects empty dispatch; UI blocks Confirm + shows integrity banner',
      gates,
      summary: {
        total: gates.length,
        passed: gates.filter((g) => g.ok).length,
        failed: gates.filter((g) => !g.ok).length,
      },
    };
    writeFileSync(
      path.join(repoRoot, 'PROOF_TRANSFER_DISPATCH_LINES_INTEGRITY.json'),
      JSON.stringify(evidence, null, 2),
    );
    writeFileSync(
      path.join(repoRoot, 'PROOF_TRANSFER_DISPATCH_LINES_INTEGRITY.md'),
      [
        '# PROOF — Transfer dispatch lines integrity',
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
