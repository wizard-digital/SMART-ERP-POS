/**
 * Internal Supply — no duplicated functionality (SSOT).
 * Run: npx vitest run src/__tests__/internal-supply-ssot-no-duplicate.evidence.test.ts
 */
import { afterAll, describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { resolveStoreIssuePath } from '@shared/domain/internalSupplyWorkbenchSsot';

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

describe('EVIDENCE — Internal Supply SSOT no-duplicate', () => {
  const api = read('samplepos.client/src/utils/api.ts');
  const reqRoutes = read('SamplePOS.Server/src/modules/requisition/requisitionRoutes.ts');
  const app = read('samplepos.client/src/App.tsx');
  const issuePage = read('samplepos.client/src/pages/kitchen/KitchenStoreIssuePage.tsx');
  const picker = read('samplepos.client/src/components/kitchen/StoreIssueLinePicker.tsx');
  const notifications = read('SamplePOS.Server/src/modules/notifications/catalog.ts');
  const rbac = read('shared/utils/warehouseRbac.ts');
  const ssot = read('shared/domain/internalSupplyWorkbenchSsot.ts');
  const statusSsot = read('shared/utils/storeTransferStatusSsot.ts');
  const header = read(
    'samplepos.client/src/components/inventory/TransferApprovalWorkspaceHeader.tsx',
  );
  const fulfill = read('samplepos.client/src/pages/inventory/TransferApprovalsPage.tsx');
  const warehouseHook = read('samplepos.client/src/hooks/useWarehouse.ts');
  const commandCenter = read('samplepos.client/src/hooks/useInventoryCommandCenter.ts');
  const networkKpis = read('samplepos.client/src/hooks/useWarehouseNetworkKpis.ts');
  const storeDashboard = read('samplepos.client/src/hooks/useStoreDashboard.ts');
  const transfersPage = read('samplepos.client/src/pages/inventory/StoreTransfersPage.tsx');
  const reqEnabled = read('samplepos.client/src/hooks/useRequisitionEngineEnabled.ts');
  const issueEnabled = read('samplepos.client/src/hooks/useInternalIssueEngineEnabled.ts');

  it('one write surface for REQUEST / Store Issue', () => {
    gate(
      'REQUISITION_FLAG_ONLY',
      api.includes('/** Flag only') &&
        api.includes('requisitions:') &&
        api.includes("('requisitions/enabled')") &&
        !api.includes("apiClient.post<ApiResponse>('requisitions'") &&
        !api.includes('requisitions/${id}/approve') &&
        reqRoutes.includes("writeSurface: 'inventory/store-transfers'") &&
        !reqRoutes.includes('CreateRequisitionSchema') &&
        !reqRoutes.includes('/:id/approve'),
      'Client/server requisitions API is flag/status only; writes = store-transfers',
    );
    gate(
      'STORE_ISSUE_CLIENT_SSOT',
      api.includes('storeIssues:') &&
        api.includes("('store-issues/enabled')") &&
        issuePage.includes('api.storeIssues.') &&
        !issuePage.includes('api.kitchenProduction.list') &&
        !issuePage.includes('api.kitchenProduction.create') &&
        picker.includes('api.storeIssues.availability') &&
        !api.includes('listIssues:') &&
        !api.includes('createIssue:'),
      'Store Issue UI + client use api.storeIssues only (no kitchenProduction aliases)',
    );
    gate(
      'TRANSFER_CREATE_CLIENT_SURFACE',
      api.includes('forceWorkflowMode?:') &&
        api.includes('uomId?: string | null') &&
        api.includes('conversionFactor?: number | string | null') &&
        warehouseHook.includes('CreateStoreTransferInput') &&
        warehouseHook.includes('Parameters<typeof api.warehouse.storeTransfers.create>') &&
        transfersPage.includes("forceWorkflowMode: requisitionHub ? 'REQUEST'") &&
        transfersPage.includes('uomId: l.uomId') &&
        transfersPage.includes('conversionFactor: l.conversionFactor') &&
        reqEnabled.includes('api.requisitions.getEnabled') &&
        issueEnabled.includes('api.storeIssues.getEnabled'),
      'api + useCreateStoreTransfer expose UoM/REQUEST; enable hooks call live surfaces',
    );
    gate(
      'OPEN_STATUS_KPI_SSOT',
      statusSsot.includes('PARTIALLY_APPROVED') &&
        statusSsot.includes('PARTIALLY_DISPATCHED') &&
        statusSsot.includes('PARTIALLY_RECEIVED') &&
        statusSsot.includes('OPEN_STORE_TRANSFER_STATUS_SET') &&
        commandCenter.includes('OPEN_STORE_TRANSFER_STATUS_SET') &&
        networkKpis.includes('OPEN_STORE_TRANSFER_STATUS_SET') &&
        storeDashboard.includes('OPEN_STORE_TRANSFER_STATUS_SET') &&
        !commandCenter.includes("new Set(['DRAFT', 'APPROVED', 'DISPATCHED', 'IN_TRANSIT'])") &&
        !networkKpis.includes("new Set(['DRAFT', 'APPROVED', 'DISPATCHED', 'IN_TRANSIT'])") &&
        !storeDashboard.includes("new Set(['DRAFT', 'APPROVED', 'DISPATCHED', 'IN_TRANSIT'])"),
      'Command center + network KPIs + store dashboard use OPEN_STORE_TRANSFER_STATUS_SET (incl PARTIAL*)',
    );
  });

  it('one desk path; no parallel status vocabularies', () => {
    gate(
      'LEGACY_REQUISITIONS_REDIRECT',
      app.includes('path="/inventory/requisitions"') &&
        app.includes('Navigate to="/inventory/internal-supply/requests"'),
      'Legacy /inventory/requisitions is Navigate-only into Internal Supply',
    );
    gate(
      'ISSUE_PATH_HELPER',
      ssot.includes('resolveStoreIssuePath') &&
        resolveStoreIssuePath({
          isMultistoreEnabled: true,
          requisitionEngineEnabled: true,
          restaurantEnabled: true,
          internalIssueEngineEnabled: true,
        }) === '/inventory/internal-supply/issue',
      'resolveStoreIssuePath prefers Internal Supply Issue when live',
    );
    gate(
      'NOTIFY_FULFILL_DESK',
      notifications.includes("navigationPath: () => '/inventory/internal-supply/fulfill'") &&
        !notifications.includes("navigationPath: () => '/inventory/transfer-approvals'"),
      'Transfer notifications deep-link to Internal Supply Fulfill',
    );
    gate(
      'STATUS_OPEN_SSOT',
      statusSsot.includes('storeTransferStatusLabel') &&
        !statusSsot.includes('internalSupplyStatusLabel') &&
        header.includes('storeTransferStatusLabel') &&
        fulfill.includes('OPEN_STORE_TRANSFER_STATUSES') &&
        rbac.includes('/inventory/internal-supply'),
      'Status/OPEN helpers + warehouse RBAC use one SSOT',
    );
  });
});

afterAll(() => {
  const passed = gates.every((g) => g.ok);
  const payload = {
    suite: 'INTERNAL_SUPPLY_SSOT_NO_DUPLICATE',
    passed,
    companionReverify: 'PROOF_INTERNAL_SUPPLY_CLIENT_SURFACE_REVERIFY.json',
    contract:
      'One REQUEST write surface (store-transfers), one Store Issue client, one desk path, one status vocabulary. Accurate parity/scan lives in companion reverify.',
    gates,
    generatedAt: new Date().toISOString(),
  };
  writeFileSync(
    path.join(repoRoot, 'PROOF_INTERNAL_SUPPLY_SSOT_NO_DUPLICATE.json'),
    `${JSON.stringify(payload, null, 2)}\n`,
    'utf8',
  );
  writeFileSync(
    path.join(repoRoot, 'PROOF_INTERNAL_SUPPLY_SSOT_NO_DUPLICATE.md'),
    [
      '# PROOF — Internal Supply SSOT (no duplicate functionality)',
      '',
      `- Passed: **${passed}**`,
      `- Gates: ${gates.filter((g) => g.ok).length}/${gates.length}`,
      `- Companion accuracy pack: \`PROOF_INTERNAL_SUPPLY_CLIENT_SURFACE_REVERIFY.json\``,
      '',
      payload.contract,
      '',
      ...gates.map((g) => `- [${g.ok ? 'x' : ' '}] ${g.id}: ${g.detail}`),
      '',
    ].join('\n'),
    'utf8',
  );
});
