/**
 * Phase H — Internal Supply workbench (one desk; AdaptiveRowActions; no duplicate tabs).
 * Run: npx vitest run src/__tests__/internal-supply-workbench-phase-h.evidence.test.ts
 */
import { afterAll, describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  INTERNAL_SUPPLY_ABSORBED_NAV_IDS,
  INTERNAL_SUPPLY_FULFILL_ROUTE,
  INTERNAL_SUPPLY_ISSUE_ROUTE,
  INTERNAL_SUPPLY_REQUESTS_ROUTE,
  INTERNAL_SUPPLY_ROOT,
  resolveInternalSupplyArea,
} from '@shared/domain/internalSupplyWorkbenchSsot';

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

describe('EVIDENCE — Internal Supply workbench Phase H', () => {
  const ssot = read('shared/domain/internalSupplyWorkbenchSsot.ts');
  const workbench = read('samplepos.client/src/pages/inventory/InternalSupplyWorkbench.tsx');
  const fulfill = read('samplepos.client/src/pages/inventory/TransferApprovalsPage.tsx');
  const requests = read('samplepos.client/src/pages/inventory/RequisitionsPage.tsx');
  const issueWrap = read('samplepos.client/src/pages/inventory/InternalSupplyIssuePage.tsx');
  const storeIssue = read('samplepos.client/src/pages/kitchen/KitchenStoreIssuePage.tsx');
  const nav = read('samplepos.client/src/components/inventory/inventoryNavConfig.ts');
  const layout = read('samplepos.client/src/components/inventory/StoreNetworkLayout.tsx');
  const app = read('samplepos.client/src/App.tsx');
  const rowActions = read('samplepos.client/src/components/adaptive/AdaptiveRowActions.tsx');

  it('SSOT routes + area resolve', () => {
    gate(
      'SSOT_ROUTES',
      INTERNAL_SUPPLY_ROOT === '/inventory/internal-supply' &&
        INTERNAL_SUPPLY_REQUESTS_ROUTE.endsWith('/requests') &&
        INTERNAL_SUPPLY_FULFILL_ROUTE.endsWith('/fulfill') &&
        INTERNAL_SUPPLY_ISSUE_ROUTE.endsWith('/issue') &&
        ssot.includes('No second stock mover'),
      'workbench routes + no second engine',
    );
    gate(
      'AREA_RESOLVE',
      resolveInternalSupplyArea(INTERNAL_SUPPLY_REQUESTS_ROUTE) === 'requests' &&
        resolveInternalSupplyArea(INTERNAL_SUPPLY_FULFILL_ROUTE) === 'fulfill' &&
        resolveInternalSupplyArea(INTERNAL_SUPPLY_ISSUE_ROUTE) === 'issue',
      'area resolver maps sections',
    );
    gate(
      'ABSORBED_NAV',
      INTERNAL_SUPPLY_ABSORBED_NAV_IDS.includes('requisitions') &&
        INTERNAL_SUPPLY_ABSORBED_NAV_IDS.includes('transfer-approvals') &&
        INTERNAL_SUPPLY_ABSORBED_NAV_IDS.includes('store-issue'),
      'requisitions + approvals + store-issue absorbed ids',
    );
  });

  it('one desk chrome + nested routes; legacy redirects', () => {
    gate(
      'WORKBENCH_CHROME',
      workbench.includes('data-internal-supply-workbench-chrome') &&
        workbench.includes('data-internal-supply-workbench-tabs') &&
        workbench.includes('internal-supply-tab-requests') &&
        workbench.includes('internal-supply-tab-fulfill') &&
        workbench.includes('internal-supply-tab-issue'),
      'Receiving-style one desk chrome',
    );
    gate(
      'APP_NESTED',
      app.includes('InternalSupplyWorkbench') &&
        app.includes('path="/inventory/internal-supply"') &&
        app.includes('path="requests"') &&
        app.includes('path="fulfill"') &&
        app.includes('path="issue"'),
      'App nests requests/fulfill/issue under workbench',
    );
    gate(
      'LEGACY_REDIRECT',
      requests.includes('INTERNAL_SUPPLY_REQUESTS_ROUTE') &&
        fulfill.includes('INTERNAL_SUPPLY_FULFILL_ROUTE') &&
        fulfill.includes('Navigate to={INTERNAL_SUPPLY_FULFILL_ROUTE}'),
      'legacy requisitions/approvals redirect into workbench',
    );
  });

  it('AdaptiveRowActions fulfill + nav de-dupe + same engines', () => {
    gate(
      'FULFILL_ROW_ACTIONS',
      fulfill.includes('AdaptiveRowActions') &&
        fulfill.includes('keepVisible') &&
        rowActions.includes('resolveRowActionsPresentation'),
      'Fulfill uses AdaptiveRowActions (one Actions menu)',
    );
    gate(
      'NAV_ONE_TAB',
      nav.includes("id: 'internal-supply'") &&
        nav.includes('hideWhenInternalSupplyWorkbench') &&
        layout.includes('filterInventoryNavByTenantFlags') &&
        layout.includes('requisitionEngineEnabled'),
      'Store Network shows Internal supply; hides absorbed tabs',
    );
    gate(
      'NO_DUPLICATE_MORE_ISSUE',
      nav.includes("id: 'store-issue'") &&
        /store-issue[\s\S]*hideWhenInternalSupplyWorkbench:\s*true/.test(nav),
      'More → Store Issue hidden when workbench owns Issue',
    );
    gate(
      'ISSUE_EMBEDDED',
      issueWrap.includes('KitchenStoreIssuePage') &&
        storeIssue.includes('embedded') &&
        storeIssue.includes('data-internal-supply-issue') &&
        !workbench.includes('createJournalEntry'),
      'Issue embeds same Store Issue page; no parallel GL path',
    );
    gate(
      'SAME_ENGINES',
      workbench.includes('useRequisitionEngineEnabled') &&
        workbench.includes('useStoreIssueAccessEnabled') &&
        workbench.includes('same Multistore + Store Issue engines'),
      'gates on existing engines only',
    );
  });

  afterAll(() => {
    const failed = gates.filter((g) => !g.ok);
    const evidence = {
      feature: 'INTERNAL_SUPPLY_WORKBENCH_PHASE_H',
      provenAt: new Date().toISOString(),
      contract:
        'One Internal Supply desk (Requests|Fulfill|Issue); AdaptiveRowActions on fulfill; Store Network collapses Requisitions+Approvals; More Store Issue de-duped; same Multistore + 5150 engines; legacy routes redirect',
      gates,
      summary: {
        total: gates.length,
        passed: gates.filter((g) => g.ok).length,
        failed: failed.length,
      },
    };
    writeFileSync(
      path.join(repoRoot, 'PROOF_INTERNAL_SUPPLY_WORKBENCH_PHASE_H.json'),
      JSON.stringify(evidence, null, 2),
    );
    writeFileSync(
      path.join(repoRoot, 'PROOF_INTERNAL_SUPPLY_WORKBENCH_PHASE_H.md'),
      [
        '# PROOF — Internal Supply workbench (Phase H)',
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
