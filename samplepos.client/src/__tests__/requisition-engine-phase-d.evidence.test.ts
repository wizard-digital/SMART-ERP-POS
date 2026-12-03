/**
 * Phase D — Requisition bridge on store transfers (integrity / no gaps).
 * Run: npx vitest run src/__tests__/requisition-engine-phase-d.evidence.test.ts
 */
import { afterAll, describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  REQUISITION_APPROVE_FORBIDDEN_STOCK_TOKENS,
  REQUISITION_FULFILLMENT_ENGINE,
  mapTransferStatusToRequisitionView,
  toRequisitionLineQtyView,
} from '@shared/requisition';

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

describe('EVIDENCE — Requisition Phase D bridge', () => {
  const bridge = read('shared/requisition/requisitionTransferBridgeSsot.ts');
  const routes = read('SamplePOS.Server/src/modules/requisition/requisitionRoutes.ts');
  const workflow = read(
    'SamplePOS.Server/src/modules/inventory/warehouse/transferWorkflowService.ts',
  );
  const approveSrc = read(
    'SamplePOS.Server/src/modules/inventory/warehouse/storeTransferService.ts',
  );
  const page = read('samplepos.client/src/pages/inventory/RequisitionsPage.tsx');
  const transfersPage = read('samplepos.client/src/pages/inventory/StoreTransfersPage.tsx');
  const nav = read('samplepos.client/src/components/inventory/inventoryNavConfig.ts');
  const app = read('samplepos.client/src/App.tsx');
  const layout = read('samplepos.client/src/components/InventoryLayout.tsx');

  it('SSOT bridge: statuses + qty fields + fulfillment engine', () => {
    gate(
      'FULFILLMENT_SSOT',
      REQUISITION_FULFILLMENT_ENGINE === 'store_transfers' &&
        bridge.includes('store_transfers'),
      'fulfillment is store_transfers',
    );
    gate(
      'STATUS_MAP',
      mapTransferStatusToRequisitionView('DRAFT') === 'DRAFT_PENDING_APPROVAL' &&
        mapTransferStatusToRequisitionView('RECEIVED') === 'FULFILLED',
      'transfer statuses map to requisition views',
    );
    gate(
      'QTY_PRESERVE',
      toRequisitionLineQtyView({
        quantity: 10,
        quantityApproved: 8,
        availableAtSource: 8,
      }).requestedQty === 10,
      'requested qty never overwritten by approved',
    );
  });

  it('Flag API only; REQUEST writes via store-transfers; approve has no stock movers', () => {
    gate(
      'FORCE_REQUEST',
      transfersPage.includes("forceWorkflowMode: requisitionHub ? 'REQUEST'") &&
        workflow.includes("forceWorkflowMode === 'REQUEST'"),
      'REQUEST create is forced on store-transfers hub (not a second API)',
    );
    gate(
      'FLAG_ONLY_ROUTES',
      routes.includes('/enabled') &&
        routes.includes('/status') &&
        routes.includes("writeSurface: 'inventory/store-transfers'") &&
        !routes.includes('/:id/approve') &&
        !routes.includes('CreateRequisitionSchema'),
      'requisitions mount is flag/status only — no duplicate write surface',
    );

    const approveFn = approveSrc.slice(
      approveSrc.indexOf('async approveTransfer'),
      approveSrc.indexOf('async dispatchTransfer'),
    );
    const forbiddenHit = REQUISITION_APPROVE_FORBIDDEN_STOCK_TOKENS.filter((tok) =>
      approveFn.includes(tok),
    );
    gate(
      'APPROVE_NO_STOCK_MOVE',
      forbiddenHit.length === 0,
      `approveTransfer must not reference stock movers (${forbiddenHit.join(', ') || 'none'})`,
    );
  });

  it('UI hub gated by engine; nav + route + force REQUEST on create', () => {
    gate(
      'PAGE_GATE',
      page.includes('useRequisitionEngineEnabled') &&
        page.includes('requisitionHub') &&
        page.includes('Navigate'),
      'RequisitionsPage redirects when engine off',
    );
    gate(
      'HUB_FORCE_REQUEST',
      transfersPage.includes("forceWorkflowMode: requisitionHub ? 'REQUEST'") &&
        transfersPage.includes('requisitionHub'),
      'UI create from requisition hub forces REQUEST',
    );
    gate(
      'NAV_FLAG',
      nav.includes("id: 'internal-supply'") &&
        nav.includes('requisitionEngineOnly: true') &&
        layout.includes('useRequisitionEngineEnabled') &&
        layout.includes('filterInventoryNavByTenantFlags'),
      'Internal supply nav gated by requisition engine',
    );
    gate(
      'APP_ROUTE',
      app.includes('/inventory/internal-supply') &&
        app.includes('RequisitionsPage') &&
        (app.includes('/inventory/requisitions') || page.includes('INTERNAL_SUPPLY_REQUESTS_ROUTE')),
      'App workbench + Requests surface wired',
    );
  });

  afterAll(() => {
    const failed = gates.filter((g) => !g.ok);
    const evidence = {
      feature: 'REQUISITION_ENGINE_PHASE_D',
      provenAt: new Date().toISOString(),
      contract:
        'Requisitions = REQUEST store_transfers; forceWorkflowMode REQUEST; approve does not move stock; nav/route gated by engine; qty view preserves requested',
      gates,
      summary: {
        total: gates.length,
        passed: gates.filter((g) => g.ok).length,
        failed: failed.length,
      },
    };
    writeFileSync(
      path.join(repoRoot, 'PROOF_REQUISITION_ENGINE_PHASE_D.json'),
      JSON.stringify(evidence, null, 2),
    );
    writeFileSync(
      path.join(repoRoot, 'PROOF_REQUISITION_ENGINE_PHASE_D.md'),
      [
        '# PROOF — Requisition engine (Phase D)',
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
