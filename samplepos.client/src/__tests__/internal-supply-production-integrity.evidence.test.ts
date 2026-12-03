/**
 * Internal Supply production integrity lock — dual paths, status SSOT, approve UX.
 * Run: npx vitest run src/__tests__/internal-supply-production-integrity.evidence.test.ts
 */
import { afterAll, describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  OPEN_STORE_TRANSFER_STATUSES,
  storeTransferStatusLabel,
} from '../../../shared/utils/storeTransferStatusSsot';
import { isInternalSupplyWorkbenchActive } from '@shared/domain/internalSupplyWorkbenchSsot';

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

describe('EVIDENCE — Internal Supply production integrity', () => {
  const statusSsot = read('shared/utils/storeTransferStatusSsot.ts');
  const transfersPage = read('samplepos.client/src/pages/inventory/StoreTransfersPage.tsx');
  const toolbar = read('samplepos.client/src/components/inventory/TransferApprovalToolbar.tsx');
  const workspace = read(
    'samplepos.client/src/components/inventory/TransferNegotiationWorkspace.tsx',
  );
  const timeline = read('samplepos.client/src/components/inventory/TransferStatusTimeline.tsx');
  const pdfBody = read('SamplePOS.Server/src/modules/documents/bodies/storeTransferBody.ts');
  const listRepo = read(
    'SamplePOS.Server/src/modules/inventory/warehouse/storeTransferRepository.ts',
  );
  const kitchenIssue = read('samplepos.client/src/pages/kitchen/KitchenStoreIssuePage.tsx');
  const cmd = read('samplepos.client/src/hooks/useInventoryCommandCenter.ts');
  const kpis = read('samplepos.client/src/hooks/useWarehouseNetworkKpis.ts');

  it('status vocabulary is single SSOT', () => {
    gate(
      'STATUS_SSOT',
      storeTransferStatusLabel('DRAFT') === 'Pending approval' &&
        storeTransferStatusLabel('RECEIVED') === 'Completed' &&
        statusSsot.includes('OPEN_STORE_TRANSFER_STATUSES') &&
        timeline.includes('storeTransferStatusLabel') &&
        timeline.includes('REQUEST_TIMELINE_STEPS'),
      'Timeline + labels use storeTransferStatusSsot',
    );
    gate(
      'OPEN_INCLUDES_PARTIAL',
      OPEN_STORE_TRANSFER_STATUSES.includes('PARTIALLY_APPROVED') &&
        OPEN_STORE_TRANSFER_STATUSES.includes('PARTIALLY_DISPATCHED') &&
        cmd.includes('OPEN_STORE_TRANSFER_STATUS_SET') &&
        kpis.includes('OPEN_STORE_TRANSFER_STATUS_SET'),
      'Pending KPIs include PARTIAL* open statuses',
    );
  });

  it('REQUEST create owned by Internal Supply when workbench active', () => {
    gate(
      'WORKBENCH_GATE',
      isInternalSupplyWorkbenchActive({
        isMultistoreEnabled: true,
        requisitionEngineEnabled: true,
      }),
      'Workbench active when Multistore ∧ requisition',
    );
    gate(
      'TRANSFERS_DIRECT_ONLY',
      transfersPage.includes('requestOwnedByWorkbench') &&
        transfersPage.includes("workflowMode !== 'REQUEST'") &&
        transfersPage.includes('data-transfers-direct-only') &&
        transfersPage.includes('INTERNAL_SUPPLY_REQUESTS_ROUTE'),
      'Transfers page hides REQUEST rows/create when workbench owns requests',
    );
  });

  it('approve UX + PDF + list actors + issue redirect', () => {
    gate(
      'APPROVE_UX',
      toolbar.includes('Set full qty') &&
        toolbar.includes('data-approval-bulk-actions') &&
        !toolbar.includes('onGenerateTransfer') &&
        workspace.includes('data-generate-transfer="true"') &&
        workspace.includes("data-fulfill-confirm=\"approve\"") &&
        workspace.includes('lineSeedKey') &&
        workspace.includes('lines.map((l) => l.id)'),
      'Bulk qty helpers only; Generate transfer is footer primary; seed by line ids',
    );
    gate(
      'PDF_HUMANIZE',
      pdfBody.includes('storeTransferStatusLabel') &&
        pdfBody.includes('storeTransferWorkflowModeLabel') &&
        pdfBody.includes("header: 'Detail'"),
      'PDF prints human status/mode and audit detail',
    );
    gate(
      'LIST_ACTORS',
      listRepo.includes('listTransfers') &&
        listRepo.includes('created_by_name') &&
        listRepo.includes('LIMIT $1') &&
        /limit = 200/.test(listRepo),
      'listTransfers joins actor names and raises default limit',
    );
    gate(
      'ISSUE_REDIRECT',
      kitchenIssue.includes('redirectToInternalSupplyIssue') &&
        kitchenIssue.includes('INTERNAL_SUPPLY_ISSUE_ROUTE') &&
        kitchenIssue.includes('isInternalSupplyIssueSectionLive'),
      'Kitchen Store Issue redirects into Internal Supply Issue when live',
    );
  });
});

afterAll(() => {
  const passed = gates.every((g) => g.ok);
  const payload = {
    suite: 'INTERNAL_SUPPLY_PRODUCTION_INTEGRITY',
    passed,
    gates,
    generatedAt: new Date().toISOString(),
  };
  writeFileSync(
    path.join(repoRoot, 'PROOF_INTERNAL_SUPPLY_PRODUCTION_INTEGRITY.json'),
    `${JSON.stringify(payload, null, 2)}\n`,
    'utf8',
  );
  writeFileSync(
    path.join(repoRoot, 'PROOF_INTERNAL_SUPPLY_PRODUCTION_INTEGRITY.md'),
    [
      '# PROOF — Internal Supply production integrity',
      '',
      `- Passed: **${passed}**`,
      `- Gates: ${gates.filter((g) => g.ok).length}/${gates.length}`,
      '',
      'Locks dual REQUEST path, status vocabulary, approve UX, PDF, list actors, Issue redirect.',
      '',
      ...gates.map((g) => `- [${g.ok ? 'x' : ' '}] ${g.id}: ${g.detail}`),
      '',
    ].join('\n'),
    'utf8',
  );
});
