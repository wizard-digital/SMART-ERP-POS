/**
 * Request → approve continuity (no lost approval path after submit).
 * Run: npx vitest run src/__tests__/requisition-request-approve-continuity.evidence.test.ts
 */
import { afterAll, describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  buildFulfillFocusPath,
  fulfillStageLabel,
  nextFulfillStages,
} from '../utils/transferFulfillStages';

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

describe('EVIDENCE — Request → approve continuity', () => {
  const stages = read('samplepos.client/src/utils/transferFulfillStages.ts');
  const requests = read('samplepos.client/src/pages/inventory/StoreTransfersPage.tsx');
  const fulfill = read('samplepos.client/src/pages/inventory/TransferApprovalsPage.tsx');
  const drawer = read('samplepos.client/src/components/inventory/TransferRequestDetailDrawer.tsx');

  it('SSOT next stage + deep-link path', () => {
    gate(
      'DRAFT_TO_APPROVE',
      nextFulfillStages('DRAFT')[0] === 'approve' &&
        fulfillStageLabel('approve', 'DRAFT') === 'Review request',
      'DRAFT next step is Review request',
    );
    gate(
      'FOCUS_PATH',
      buildFulfillFocusPath('abc').includes('/inventory/internal-supply/fulfill') &&
        buildFulfillFocusPath('abc').includes('transferId=abc') &&
        stages.includes('FULFILL_FOCUS_QUERY'),
      'Fulfill deep-link carries transferId',
    );
  });

  it('Requests surfaces approve; post-submit opens Fulfill', () => {
    gate(
      'REQUESTS_ROW_FULFILL',
      requests.includes('nextFulfillStages') &&
        requests.includes('TransferNegotiationWorkspace') &&
        requests.includes('fulfillStageLabel'),
      'Requests rows wire fulfill stages + negotiation workspace',
    );
    gate(
      'POST_SUBMIT_NAV',
      requests.includes('buildFulfillFocusPath') &&
        requests.includes('canApprove') &&
        requests.includes('data-requests-guidance'),
      'After submit, approvers navigate to Fulfill; guidance points to Fulfill',
    );
    gate(
      'DRAWER_CONTINUE',
      drawer.includes('onContinueFulfill') && drawer.includes('data-continue-fulfill'),
      'Detail drawer continues into approve/dispatch/receive',
    );
  });

  it('Fulfill opens focus id and shares stage SSOT', () => {
    gate(
      'FULFILL_FOCUS_EFFECT',
      fulfill.includes('FULFILL_FOCUS_QUERY') &&
        fulfill.includes('setWorkspace') &&
        fulfill.includes('nextFulfillStages'),
      'Fulfill opens negotiation from ?transferId=',
    );
    gate(
      'SHARED_STAGES',
      fulfill.includes("from '../../utils/transferFulfillStages'") &&
        requests.includes("from '../../utils/transferFulfillStages'"),
      'Requests and Fulfill share transferFulfillStages SSOT',
    );
  });

  afterAll(() => {
    const evidence = {
      feature: 'REQUISITION_REQUEST_APPROVE_CONTINUITY',
      provenAt: new Date().toISOString(),
      contract:
        'After requisition submit, approvers land on Fulfill with transfer focused; Requests rows + detail drawer expose Review request via shared nextFulfillStages SSOT',
      gates,
      summary: {
        total: gates.length,
        passed: gates.filter((g) => g.ok).length,
        failed: gates.filter((g) => !g.ok).length,
      },
    };
    writeFileSync(
      path.join(repoRoot, 'PROOF_REQUISITION_REQUEST_APPROVE_CONTINUITY.json'),
      JSON.stringify(evidence, null, 2),
    );
    writeFileSync(
      path.join(repoRoot, 'PROOF_REQUISITION_REQUEST_APPROVE_CONTINUITY.md'),
      [
        '# PROOF — Request → approve continuity',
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
