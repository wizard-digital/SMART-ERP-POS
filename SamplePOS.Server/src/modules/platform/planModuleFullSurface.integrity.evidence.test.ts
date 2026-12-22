/**
 * Full-surface integrity — selected plan modules must be fully usable.
 * Verdict NOT_PRODUCTION_READY only if a gate fails or open CRITICAL remains.
 */
import { readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  ACCOUNTING_NAV_PLAN_FEATURE,
  INVENTORY_NAV_PLAN_FEATURE,
  PLAN_MODULE_REQUIRES,
  expandPlanModuleCompanions,
  missingModuleCompanions,
  normalizeEntitlementsForSave,
  planFeaturesAllowModule,
} from '../../../../shared/capabilities/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../..');

type Gate = { id: string; ok: boolean; detail: string; severity: 'CRITICAL' | 'HIGH' | 'MEDIUM' };
const gates: Gate[] = [];

function gate(
  id: string,
  ok: boolean,
  detail: string,
  severity: Gate['severity'] = 'CRITICAL',
): void {
  gates.push({ id, ok, detail, severity });
  expect({ id, ok, detail }).toEqual({ id, ok: true, detail });
}

// Character-window regexes below must not depend on core.autocrlf (CRLF checkouts are longer).
function read(rel: string): string {
  return readFileSync(path.join(repoRoot, rel), 'utf8').replace(/\r\n/g, '\n');
}

describe('plan module full-surface integrity', () => {
  afterAll(() => {
    const passed = gates.filter((g) => g.ok).length;
    const failed = gates.filter((g) => !g.ok);
    const payload = {
      verdict: failed.length === 0 ? 'LOCAL_SSOT_CLOSED' : 'NOT_PRODUCTION_READY',
      note:
        'Local SSOT + discoverability closed. Deploy + live click still required before production claim.',
      passed,
      total: gates.length,
      failed,
      companions: PLAN_MODULE_REQUIRES,
      generatedAt: new Date().toISOString(),
    };
    writeFileSync(
      path.join(repoRoot, 'PROOF_PLAN_MODULE_FULL_SURFACE.json'),
      JSON.stringify(payload, null, 2),
    );
    writeFileSync(
      path.join(repoRoot, 'PROOF_PLAN_MODULE_FULL_SURFACE.md'),
      [
        '# Plan module full-surface',
        '',
        `**Verdict: ${payload.verdict}** (${passed}/${gates.length})`,
        '',
        payload.note,
        '',
        '| Sev | Gate | OK | Detail |',
        '|---|---|---|---|',
        ...gates.map(
          (g) =>
            `| ${g.severity} | ${g.id} | ${g.ok ? 'PASS' : 'FAIL'} | ${g.detail.replace(/\|/g, '/')} |`,
        ),
        '',
      ].join('\n'),
    );
    // eslint-disable-next-line no-console
    console.log(`PLAN_FULL_SURFACE ${passed}/${gates.length} ${payload.verdict}`);
  });

  it('companions expand on save', () => {
    gate(
      'SALES_NEEDS_POS',
      expandPlanModuleCompanions(['sales']).includes('pos'),
      'sales → pos',
    );
    gate(
      'PO_NEEDS_INV_SUP',
      (() => {
        const po = expandPlanModuleCompanions(['purchase_orders']);
        return po.includes('inventory') && po.includes('suppliers');
      })(),
      'purchase_orders → inventory+suppliers',
    );
    gate(
      'INVOICES_NEEDS_CUST',
      expandPlanModuleCompanions(['invoices']).includes('customers'),
      'invoices → customers',
    );
    gate(
      'SAVE_EXPANDS',
      normalizeEntitlementsForSave(['sales', 'basic_reports']).includes('pos'),
      'normalize expands companions',
    );
    gate(
      'MISSING_DETECT',
      missingModuleCompanions(['sales']).some((m) => m.module === 'sales'),
      'detects hollow sales',
    );
  });

  it('Inventory / Accounting nested SSOT', () => {
    const nav = read('samplepos.client/src/components/inventory/inventoryNavConfig.ts');
    const layout = read('samplepos.client/src/components/InventoryLayout.tsx');
    const acct = read('samplepos.client/src/components/AccountingLayout.tsx');
    const app = read('samplepos.client/src/App.tsx');
    const server = read('SamplePOS.Server/src/server.ts');

    gate(
      'INV_NAV_PO',
      nav.includes("requiredPlanFeature: 'purchase_orders'") &&
        INVENTORY_NAV_PLAN_FEATURE['purchase-orders'] === 'purchase_orders',
      'PO tab plan-gated',
    );
    gate(
      'INV_LAYOUT_FILTER',
      layout.includes('filterInventoryNavByPlanFeatures'),
      'InventoryLayout plan filter',
    );
    gate(
      'GR_UI_INV',
      /path="\/inventory\/goods-receipts"[\s\S]{0,280}requiredFeature="inventory"/.test(app),
      'GR UI = inventory',
    );
    gate(
      'ACCT_FILTER',
      acct.includes('ACCOUNTING_NAV_PLAN_FEATURE') && acct.includes('planFeaturesAllowModule'),
      'AccountingLayout plan filter',
    );
    gate(
      'ACCT_CNDN',
      ACCOUNTING_NAV_PLAN_FEATURE['/accounting/credit-debit-notes'] === 'invoices' &&
        /path="\/accounting\/credit-debit-notes"[\s\S]{0,280}requiredFeature="invoices"/.test(app),
      'CN/DN = invoices',
    );
    gate(
      'SUPPLIER_PAY',
      /path="\/accounting\/supplier-payments"[\s\S]{0,280}requiredFeature="purchase_orders"/.test(
        app,
      ),
      'Supplier payments = purchase_orders',
    );
    gate(
      'STORE_ISSUE',
      /path="\/kitchen\/store-issues"[\s\S]{0,480}requiredFeature="inventory"/.test(app),
      'Store Issue = inventory',
    );
    gate(
      'BASIC_REPORTS',
      planFeaturesAllowModule(['basic_reports'], 'reports'),
      'basic_reports aliases reports',
    );
    gate(
      'PRODUCTS_GATED',
      server.includes("requireAnyFeature(['pos', 'inventory', 'restaurant'])"),
      'products requireAnyFeature',
    );
    gate(
      'DOCS_GATED',
      !/Documents \(always available\)/.test(server) && server.includes('requireAnyFeature'),
      'documents no longer always-available',
    );
  });

  it('Layout discoverability for invoices, expenses, purchase_orders', () => {
    const layout = read('samplepos.client/src/components/Layout.tsx');
    const app = read('samplepos.client/src/App.tsx');
    const cashier = read('samplepos.client/src/utils/cashierLockdown.ts');

    gate(
      'NAV_INVOICES',
      /name:\s*'Invoices'/.test(layout) &&
        /path:\s*'\/invoices'/.test(layout) &&
        /feature:\s*'invoices'/.test(layout) &&
        /path="\/invoices"[\s\S]{0,320}requiredFeature="invoices"/.test(app),
      'Invoices top-level nav + route',
    );
    gate(
      'NAV_EXPENSES',
      /name:\s*'Expenses'/.test(layout) &&
        /path:\s*'\/expenses'/.test(layout) &&
        /feature:\s*'expenses'/.test(layout),
      'Expenses top-level nav',
    );
    gate(
      'NAV_PO',
      /name:\s*'Purchase Orders'/.test(layout) &&
        /feature:\s*'purchase_orders'/.test(layout),
      'Purchase Orders top-level nav',
    );
    gate(
      'CASHIER_PLAN',
      cashier.includes('CASHIER_NAV_PLAN_FEATURE') &&
        layout.includes('resolveCashierNavItems(restaurantEnabled, permissions, planFeatures)'),
      'cashier plan filter',
    );
    gate(
      'WAITER_PLAN',
      layout.includes("planFeaturesAllowModule(planFeatures, 'restaurant')") &&
        layout.includes("planFeaturesAllowModule(planFeatures, 'customers')"),
      'waiter plan filter',
    );
  });
});
