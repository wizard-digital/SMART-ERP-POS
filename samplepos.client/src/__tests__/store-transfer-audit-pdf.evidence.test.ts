/**
 * Store transfer audit actors + PDF export SSOT.
 * Run: npx vitest run src/__tests__/store-transfer-audit-pdf.evidence.test.ts
 */
import { afterAll, describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { presentStoreTransferAudit } from '../../../shared/utils/storeTransferAuditSsot';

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

describe('EVIDENCE — Store transfer audit actors + PDF', () => {
  const auditSsot = read('shared/utils/storeTransferAuditSsot.ts');
  const types = read('shared/types/storeTransfer.ts');
  const repo = read('SamplePOS.Server/src/modules/inventory/warehouse/storeTransferRepository.ts');
  const drawer = read('samplepos.client/src/components/inventory/TransferRequestDetailDrawer.tsx');
  const workspace = read('samplepos.client/src/components/inventory/TransferNegotiationWorkspace.tsx');
  const body = read('SamplePOS.Server/src/modules/documents/bodies/storeTransferBody.ts');
  const renderer = read('SamplePOS.Server/src/modules/documents/documentRenderer.ts');
  const routes = read('SamplePOS.Server/src/modules/documents/documentRoutes.ts');
  const policy = read('shared/authorization/documentPolicy.ts');

  it('API joins actor names on header and audit', () => {
    gate(
      'HEADER_ACTOR_NAMES',
      types.includes('createdByName') &&
        types.includes('approvedByName') &&
        types.includes('dispatchedByName') &&
        types.includes('receivedByName') &&
        repo.includes('created_by_name') &&
        repo.includes('approved_by_name') &&
        repo.includes('dispatched_by_name') &&
        repo.includes('received_by_name'),
      'Transfer header exposes request/approve/dispatch/receive actor names',
    );
    gate(
      'AUDIT_USER_JOIN',
      types.includes('userName?:') &&
        repo.includes('u.full_name AS user_name') &&
        repo.includes('listAuditEvents'),
      'Audit events join users.full_name',
    );
  });

  it('UI presents coherent audit with actors', () => {
    const collapsed = presentStoreTransferAudit([
      {
        id: 'a',
        storeTransferId: 't',
        eventType: 'CREATED',
        workflowMode: 'REQUEST',
        payload: {},
        createdAt: '2026-12-01T15:26:54.000Z',
        userName: 'Req',
      },
      {
        id: 'b',
        storeTransferId: 't',
        eventType: 'DISPATCHED',
        workflowMode: 'REQUEST',
        payload: {},
        createdAt: '2026-12-01T15:49:01.000Z',
        userName: 'Ops',
      },
      {
        id: 'c',
        storeTransferId: 't',
        eventType: 'RECEIVED',
        workflowMode: 'REQUEST',
        payload: {},
        createdAt: '2026-12-01T15:49:01.000Z',
        userName: 'Ops',
      },
      {
        id: 'd',
        storeTransferId: 't',
        eventType: 'COMPLETED',
        workflowMode: 'REQUEST',
        payload: {},
        createdAt: '2026-12-01T15:49:01.000Z',
        userName: 'Ops',
      },
      {
        id: 'e',
        storeTransferId: 't',
        eventType: 'OVERRIDE_EXECUTED',
        workflowMode: 'REQUEST',
        payload: { overrideReason: 'floor' },
        createdAt: '2026-12-01T15:49:01.000Z',
        userName: 'Ops',
      },
    ]);
    gate(
      'OVERRIDE_COLLAPSE',
      collapsed.map((r) => r.eventType).join('|') === 'CREATED|OVERRIDE_EXECUTED' &&
        auditSsot.includes('OVERRIDE_CASCADE') &&
        auditSsot.includes('presentStoreTransferAudit'),
      'Same-second override cascade collapses to override row',
    );
    gate(
      'DRAWER_ACTORS_AUDIT',
      drawer.includes('data-transfer-actors') &&
        drawer.includes('createdByName') &&
        drawer.includes('approvedByName') &&
        drawer.includes('dispatchedByName') &&
        drawer.includes('presentStoreTransferAudit') &&
        drawer.includes('data-transfer-audit'),
      'Detail drawer shows actors + presented audit',
    );
    gate(
      'WORKSPACE_AUDIT',
      workspace.includes('presentStoreTransferAudit') && workspace.includes('data-transfer-audit'),
      'Negotiation workspace uses presented audit with actors',
    );
  });

  it('PDF export is DocumentRenderer STORE_TRANSFER', () => {
    gate(
      'PDF_ROUTE_POLICY',
      routes.includes("'STORE_TRANSFER'") &&
        policy.includes('STORE_TRANSFER:') &&
        renderer.includes("case 'STORE_TRANSFER'") &&
        renderer.includes('renderStoreTransfer') &&
        body.includes('renderStoreTransferBody') &&
        body.includes('Requested by') &&
        body.includes('Audit history'),
      'STORE_TRANSFER allowed, permitted, and rendered with actors + audit',
    );
    gate(
      'DRAWER_PDF_BUTTON',
      drawer.includes('data-transfer-pdf') &&
        drawer.includes('/documents/STORE_TRANSFER/') &&
        drawer.includes('downloadFile'),
      'Detail drawer PDF button hits DocumentRenderer path',
    );
  });
});

afterAll(() => {
  const passed = gates.every((g) => g.ok);
  const payload = {
    suite: 'STORE_TRANSFER_AUDIT_PDF',
    passed,
    gates,
    generatedAt: new Date().toISOString(),
  };
  writeFileSync(
    path.join(repoRoot, 'PROOF_STORE_TRANSFER_AUDIT_PDF.json'),
    `${JSON.stringify(payload, null, 2)}\n`,
    'utf8',
  );
  writeFileSync(
    path.join(repoRoot, 'PROOF_STORE_TRANSFER_AUDIT_PDF.md'),
    [
      '# PROOF — Store transfer audit actors + PDF',
      '',
      `- Passed: **${passed}**`,
      `- Gates: ${gates.filter((g) => g.ok).length}/${gates.length}`,
      '',
      ...gates.map((g) => `- [${g.ok ? 'x' : ' '}] ${g.id}: ${g.detail}`),
      '',
    ].join('\n'),
    'utf8',
  );
});
