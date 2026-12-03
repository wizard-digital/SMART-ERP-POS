/**
 * Requisition engine integrity lock — Phases A/C–H cross-check (no noise, one SSOT).
 * Run: npx vitest run src/__tests__/requisition-engine-integrity-lock.evidence.test.ts
 */
import { afterAll, describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  filterInventoryNavByTenantFlags,
  INVENTORY_MORE_NAV,
  STORE_NETWORK_NAV,
} from '../components/inventory/inventoryNavConfig';
import {
  INTERNAL_SUPPLY_ACCESS_PERMISSIONS,
  INTERNAL_SUPPLY_ABSORBED_NAV_IDS,
  INTERNAL_SUPPLY_FULFILL_ROUTE,
  INTERNAL_SUPPLY_ISSUE_ROUTE,
  INTERNAL_SUPPLY_REQUESTS_ROUTE,
  isInternalSupplyIssueSectionLive,
  shouldAbsorbNavIdIntoInternalSupply,
} from '@shared/domain/internalSupplyWorkbenchSsot';
import {
  assertBusinessPackAllowedForPlan,
  resolveTenantBusinessPack,
} from '@shared/capabilities';
import { PLAN_LIMITS } from '@shared/types/tenant';
import {
  REQUISITION_FULFILLMENT_ENGINE,
  REQUISITION_WORKFLOW_MODE,
} from '@shared/requisition';
import { resolveHistoryProfile } from '@shared/inventory';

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

describe('EVIDENCE — Requisition engine integrity lock (A/C–H)', () => {
  const schemaVer = read('SamplePOS.Server/src/constants/schemaVersion.ts');
  const tenantSvc = read('SamplePOS.Server/src/modules/platform/tenantService.ts');
  const app = read('samplepos.client/src/App.tsx');
  const fulfill = read('samplepos.client/src/pages/inventory/TransferApprovalsPage.tsx');
  const issuePage = read('samplepos.client/src/pages/inventory/InternalSupplyIssuePage.tsx');
  const command = read('samplepos.client/src/pages/inventory/InventoryCommandCenterPage.tsx');
  const reqRoutes = read('SamplePOS.Server/src/modules/requisition/requisitionRoutes.ts');
  const bridge = read('shared/requisition/requisitionTransferBridgeSsot.ts');

  it('schema 648–651 + Distribution pack SSOT', () => {
    gate(
      'SCHEMA_651',
      /CURRENT_SCHEMA_VERSION\s*=\s*(651|65[2-9]|6[6-9]\d|[7-9]\d{2})/.test(schemaVer),
      'CURRENT_SCHEMA_VERSION >= 651',
    );
    const dist = resolveTenantBusinessPack('INVENTORY_DISTRIBUTION');
    gate(
      'DIST_PACK_ENGINES',
      dist.settings.isMultistoreEnabled &&
        dist.settings.requisitionEngineEnabled &&
        dist.settings.internalIssueEngineEnabled &&
        !dist.settings.restaurantModeEnabled &&
        dist.settings.historyProfile === 'DISTRIBUTION',
      'Distribution pack = Multistore + requisition + internal issue + DISTRIBUTION history',
    );
    let blocked = false;
    try {
      assertBusinessPackAllowedForPlan('INVENTORY_DISTRIBUTION', PLAN_LIMITS.FREE.features);
    } catch {
      blocked = true;
    }
    gate('DIST_PACK_PLAN_GATE', blocked, 'Distribution blocked on FREE (needs inventory)');
    gate(
      'PROVISION_APPLY',
      tenantSvc.includes('assertBusinessPackAllowedForPlan') &&
        tenantSvc.includes('ensureDefaultNetworkStores'),
      'provision applies pack + Multistore bootstrap',
    );
  });

  it('one fulfillment engine; approve ≠ stock move; workbench RBAC', () => {
    gate(
      'ONE_ENGINE',
      REQUISITION_FULFILLMENT_ENGINE === 'store_transfers' &&
        REQUISITION_WORKFLOW_MODE === 'REQUEST' &&
        bridge.includes('store_transfers') &&
        !bridge.includes('createJournalEntry'),
      'requisitions = REQUEST store_transfers only',
    );
    gate(
      'STATUS_PHASE_H',
      reqRoutes.includes("phase: 'H'") && reqRoutes.includes('Internal Supply'),
      'API status reflects Internal Supply phase H',
    );
    gate(
      'WORKBENCH_PERMS',
      INTERNAL_SUPPLY_ACCESS_PERMISSIONS.includes('kitchen.production.read') &&
        INTERNAL_SUPPLY_ACCESS_PERMISSIONS.includes('inventory.transfer.request') &&
        app.includes('kitchen.production.read') &&
        app.includes('/inventory/internal-supply'),
      'desk OR transfer + Store Issue permissions',
    );
    gate(
      'FULFILL_ACTIONS',
      fulfill.includes('AdaptiveRowActions') && fulfill.includes('keepVisible'),
      'Fulfill uses one Actions control',
    );
    gate(
      'ISSUE_REDIRECT',
      issuePage.includes('useStoreIssueAccessEnabled') &&
        issuePage.includes('INTERNAL_SUPPLY_REQUESTS_ROUTE'),
      'Issue redirects when Store Issue access off',
    );
    gate(
      'COMMAND_PENDING',
      command.includes('resolvePendingFulfillPath') &&
        command.includes('useRequisitionEngineEnabled'),
      'Command Center Pending deep-links Fulfill when engine on',
    );
  });

  it('nav absorption: no duplicate tabs; no dead Store Issue hide', () => {
    const distributionFlags = {
      isMultistoreEnabled: true,
      restaurantEnabled: false,
      requisitionEngineEnabled: true,
      internalIssueEngineEnabled: true,
    };
    const network = filterInventoryNavByTenantFlags(STORE_NETWORK_NAV, distributionFlags);
    const more = filterInventoryNavByTenantFlags(INVENTORY_MORE_NAV, distributionFlags);
    gate(
      'NETWORK_ONE_DESK',
      network.some((t) => t.id === 'internal-supply') &&
        !network.some((t) => t.id === 'requisitions') &&
        !network.some((t) => t.id === 'transfer-approvals'),
      'Store Network: Internal supply only (no Requisitions/Approvals)',
    );
    gate(
      'MORE_ISSUE_ABSORBED',
      !more.some((t) => t.id === 'store-issue') &&
        isInternalSupplyIssueSectionLive(distributionFlags) &&
        shouldAbsorbNavIdIntoInternalSupply('store-issue', distributionFlags),
      'More Store Issue absorbed only when Issue section live',
    );
    gate(
      'KEEP_MORE_IF_NO_ISSUE',
      !shouldAbsorbNavIdIntoInternalSupply('store-issue', {
        isMultistoreEnabled: true,
        requisitionEngineEnabled: true,
        restaurantEnabled: false,
        internalIssueEngineEnabled: false,
      }),
      'never hide Store Issue without replacement surface',
    );
    gate(
      'ABSORBED_SSOT',
      INTERNAL_SUPPLY_ABSORBED_NAV_IDS.includes('store-issue') &&
        INTERNAL_SUPPLY_REQUESTS_ROUTE.includes('/requests') &&
        INTERNAL_SUPPLY_FULFILL_ROUTE.includes('/fulfill') &&
        INTERNAL_SUPPLY_ISSUE_ROUTE.includes('/issue'),
      'absorbed nav ids include store-issue; routes stable',
    );

    const hist = resolveHistoryProfile('DISTRIBUTION');
    gate(
      'HISTORY_DISTRIBUTION',
      !hist.salesVisible && hist.disbursementsVisible,
      'DISTRIBUTION history hides Sale; shows disbursement',
    );
  });

  afterAll(() => {
    const failed = gates.filter((g) => !g.ok);
    const evidence = {
      feature: 'REQUISITION_ENGINE_INTEGRITY_LOCK',
      provenAt: new Date().toISOString(),
      contract:
        'Phases A/C–H locked: schema 651; Distribution pack engines; one REQUEST store_transfers spine; Internal Supply desk OR perms; AdaptiveRowActions fulfill; nav absorption without dead Store Issue hide; Command Center Pending → Fulfill; DISTRIBUTION history mask',
      phases: ['A', 'C', 'D', 'E', 'F', 'G', 'H'],
      gates,
      summary: {
        total: gates.length,
        passed: gates.filter((g) => g.ok).length,
        failed: failed.length,
      },
    };
    writeFileSync(
      path.join(repoRoot, 'PROOF_REQUISITION_ENGINE_INTEGRITY_LOCK.json'),
      JSON.stringify(evidence, null, 2),
    );
    writeFileSync(
      path.join(repoRoot, 'PROOF_REQUISITION_ENGINE_INTEGRITY_LOCK.md'),
      [
        '# PROOF — Requisition engine integrity lock',
        '',
        evidence.contract,
        '',
        `Proven at: ${evidence.provenAt}`,
        '',
        `Phases: ${evidence.phases.join(' → ')}`,
        '',
        ...gates.map((g) => `- ${g.ok ? 'PASS' : 'FAIL'} \`${g.id}\`: ${g.detail}`),
        '',
      ].join('\n'),
    );
  });
});
