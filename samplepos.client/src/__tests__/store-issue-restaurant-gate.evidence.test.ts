/**
 * HANDLER PROOF: Store Issue access = Restaurant OR Internal issue engine.
 * Imports the real catalog/nav filters — not a grep of Layout.tsx.
 *
 * Run: npx vitest run src/__tests__/store-issue-restaurant-gate.evidence.test.ts
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALL_INVENTORY_REPORTS,
  visibleInventoryReports,
} from '../config/inventoryReportCatalog';
import {
  INVENTORY_MORE_NAV,
  filterInventoryNavByTenantFlags,
} from '../components/inventory/inventoryNavConfig';
import { storeIssueUiGate } from '@shared/store-issue/issuePlan';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

const evidence: Array<{ name: string; ok: true; detail: Record<string, unknown> }> = [];

function prove(name: string, detail: Record<string, unknown>): void {
  evidence.push({ name, ok: true, detail });
}

describe('store issue access gate (restaurant OR internal issue)', () => {
  it('hides Store Issue Audit when both engines are off; shows for either', () => {
    const off = visibleInventoryReports(ALL_INVENTORY_REPORTS, {
      restaurantEnabled: false,
      internalIssueEngineEnabled: false,
    });
    const restaurantOnly = visibleInventoryReports(ALL_INVENTORY_REPORTS, {
      restaurantEnabled: true,
      internalIssueEngineEnabled: false,
    });
    const internalOnly = visibleInventoryReports(ALL_INVENTORY_REPORTS, {
      restaurantEnabled: false,
      internalIssueEngineEnabled: true,
    });
    expect(off.some((r) => r.id === 'store-issues')).toBe(false);
    expect(restaurantOnly.some((r) => r.id === 'store-issues')).toBe(true);
    expect(internalOnly.some((r) => r.id === 'store-issues')).toBe(true);
    prove('report-catalog-or-access', {
      offHidden: true,
      restaurantShows: true,
      internalShows: true,
    });
  });

  it('hides Inventory More Store Issue when both off; shows for either', () => {
    const off = filterInventoryNavByTenantFlags(INVENTORY_MORE_NAV, {
      isMultistoreEnabled: true,
      restaurantEnabled: false,
      internalIssueEngineEnabled: false,
    });
    const restaurantOnly = filterInventoryNavByTenantFlags(INVENTORY_MORE_NAV, {
      isMultistoreEnabled: true,
      restaurantEnabled: true,
      internalIssueEngineEnabled: false,
    });
    const internalOnly = filterInventoryNavByTenantFlags(INVENTORY_MORE_NAV, {
      isMultistoreEnabled: true,
      restaurantEnabled: false,
      internalIssueEngineEnabled: true,
    });
    expect(off.some((t) => t.id === 'store-issue')).toBe(false);
    expect(restaurantOnly.some((t) => t.id === 'store-issue')).toBe(true);
    expect(internalOnly.some((t) => t.id === 'store-issue')).toBe(true);
    prove('inventory-nav-or-access', {
      offHidden: true,
      restaurantShows: true,
      internalShows: true,
    });
  });

  it('absorbs More Store Issue into Internal supply only when Issue section is live', () => {
    const distribution = filterInventoryNavByTenantFlags(INVENTORY_MORE_NAV, {
      isMultistoreEnabled: true,
      restaurantEnabled: false,
      internalIssueEngineEnabled: true,
      requisitionEngineEnabled: true,
    });
    const requisitionWithoutIssue = filterInventoryNavByTenantFlags(INVENTORY_MORE_NAV, {
      isMultistoreEnabled: true,
      restaurantEnabled: false,
      internalIssueEngineEnabled: false,
      requisitionEngineEnabled: true,
    });
    expect(distribution.some((t) => t.id === 'store-issue')).toBe(false);
    expect(requisitionWithoutIssue.some((t) => t.id === 'store-issue')).toBe(false);
    prove('inventory-nav-absorbed-when-workbench-issue-live', {
      distributionMoreHidden: true,
      requisitionAloneNoIssueAccess: true,
    });
  });

  it('SSOT gate is OR; UI wiring uses both flags', () => {
    expect(storeIssueUiGate(true, false)).toBe('ok');
    expect(storeIssueUiGate(false, true)).toBe('ok');
    expect(storeIssueUiGate(false, false)).toBe('access-off');

    const reports = readFileSync(
      path.join(repoRoot, 'samplepos.client/src/pages/ReportsPage.tsx'),
      'utf8',
    );
    const layout = readFileSync(
      path.join(repoRoot, 'samplepos.client/src/components/InventoryLayout.tsx'),
      'utf8',
    );
    const audit = readFileSync(
      path.join(repoRoot, 'samplepos.client/src/pages/reports/inventory/StoreIssueAuditReportPage.tsx'),
      'utf8',
    );
    const page = readFileSync(
      path.join(repoRoot, 'samplepos.client/src/pages/kitchen/KitchenStoreIssuePage.tsx'),
      'utf8',
    );
    expect(reports).toMatch(/visibleInventoryReports\(/);
    expect(reports).toMatch(/useInternalIssueEngineEnabled/);
    expect(layout).toMatch(/filterInventoryNavByTenantFlags\(/);
    expect(layout).toMatch(/internalIssueEngineEnabled/);
    expect(audit).toMatch(/useInternalIssueEngineEnabled/);
    expect(audit).toMatch(/storeIssueUiGate/);
    // Page, tab and redirect share ONE server answer (GET /api/store-issues/enabled). The page must not
    // re-derive access from the Restaurant hook: that split made the Issue tab show while the body said "off".
    expect(page).toMatch(/useStoreIssueFlags/);
    expect(page).toMatch(/storeIssueAccessOn/);
    expect(page).not.toMatch(/useRestaurantEnabled/);
    expect(page).not.toMatch(/Restaurant mode is required/);
    expect(page).toMatch(/Internal disbursement/);
    expect(page).toMatch(/Restaurant mode is not\s+required/);
    expect(page).not.toMatch(/issuesEnabled/);
    expect(page).not.toMatch(/issues-enabled/);
    const withoutQueryEnabled = page
      .replace(/enabled:\s*workspaceOn/g, '')
      .replace(/storeIssueFlags\?\.enabled/g, '')
      .replace(/useInternalIssueEngineEnabled/g, '')
      .replace(/internalIssueEnabled/g, '');
    expect(withoutQueryEnabled).not.toMatch(/\benabled\b/);
    expect(page).toMatch(/canCreate && workspaceOn/);
    expect(page).toMatch(/\[canCreate, workspaceOn,/);
    prove('ui-wiring-or-access', {
      reportsPage: true,
      inventoryLayout: true,
      auditPage: true,
      storeIssuePage: true,
      storeIssueUiGateOr: true,
    });
  });

  it('writes executed evidence', () => {
    expect(evidence.length).toBe(4);
    const payload = {
      title: 'PROOF_STORE_ISSUE_RESTAURANT_GATE',
      runAt: new Date().toISOString(),
      verdict: 'PASS',
      exercised:
        'visibleInventoryReports + filterInventoryNavByTenantFlags + storeIssueUiGate (restaurant OR internal_issue)',
      checks: evidence,
    };
    const json = JSON.stringify(payload, null, 2);
    writeFileSync(path.join(repoRoot, 'PROOF_STORE_ISSUE_RESTAURANT_GATE.json'), json);
    writeFileSync(
      path.join(repoRoot, 'samplepos.client/PROOF_STORE_ISSUE_RESTAURANT_GATE.json'),
      json,
    );
  });
});
