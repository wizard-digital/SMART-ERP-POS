/**
 * EVIDENCE: Steward / Distributor — sell, search stock, own sales, no cost/margin.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SYSTEM_STEWARD_PERMISSION_KEYS,
  isSystemStewardPermission,
  isSystemCashierPermission,
} from '../../../shared/authorization/systemRoleGrants';
import { shouldRestrictSalesToOwnUser } from '../../../shared/authorization/salesPolicy';
import { canViewProductCost, redactCostFields } from '../../../shared/authorization/costVisibility';
import { canViewReportType } from '../../../shared/authorization/reportPermissions';
import {
  isStewardAllowedPath,
  isStewardLockdownActive,
  resolveStewardNavItems,
} from '../utils/stewardLockdown';
import { canOpenNavPath } from '../authorization/navAccess';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');

function readRepo(rel: string): string {
  return readFileSync(join(repoRoot, rel), 'utf8');
}

describe('Steward / Distributor permission rule', () => {
  it('default grants sell and search stock without org sales or cost', () => {
    expect([...SYSTEM_STEWARD_PERMISSION_KEYS].sort()).toEqual(
      [
        'customers.create',
        'customers.read',
        'inventory.read',
        'orders.create',
        'orders.pay',
        'orders.read',
        'pos.create',
        'pos.read',
        'reports.sales_view',
        'sales.create',
        'settings.read',
      ].sort(),
    );
    expect(SYSTEM_STEWARD_PERMISSION_KEYS).not.toContain('sales.read');
    expect(SYSTEM_STEWARD_PERMISSION_KEYS).not.toContain('inventory.cost_view');
    expect(isSystemStewardPermission({ key: 'inventory.cost_view', module: 'inventory' })).toBe(false);
    expect(isSystemCashierPermission({ key: 'inventory.cost_view', module: 'inventory' })).toBe(false);
    expect(shouldRestrictSalesToOwnUser(SYSTEM_STEWARD_PERMISSION_KEYS)).toBe(true);
    expect(canViewProductCost(SYSTEM_STEWARD_PERMISSION_KEYS)).toBe(false);
  });

  it('own-sales reports stay available; profit and other-cashier reports stay closed', () => {
    expect(canViewReportType(SYSTEM_STEWARD_PERMISSION_KEYS, 'SALES_DETAILS_REPORT')).toBe(true);
    expect(canViewReportType(SYSTEM_STEWARD_PERMISSION_KEYS, 'SALES_BY_CASHIER')).toBe(true);
    expect(canViewReportType(SYSTEM_STEWARD_PERMISSION_KEYS, 'DEPARTMENT_PROFITABILITY')).toBe(false);
    expect(canViewReportType(SYSTEM_STEWARD_PERMISSION_KEYS, 'PROFIT_MARGIN_BY_PRODUCT')).toBe(false);
    expect(canViewReportType(SYSTEM_STEWARD_PERMISSION_KEYS, 'SALES_COMPARISON')).toBe(false);
  });

  it('lockdown allows POS, inventory search, own sales, and reports', () => {
    expect(isStewardLockdownActive({ permissions: SYSTEM_STEWARD_PERMISSION_KEYS })).toBe(true);
    expect(isStewardAllowedPath('/pos')).toBe(true);
    expect(isStewardAllowedPath('/inventory/stock-levels')).toBe(true);
    expect(isStewardAllowedPath('/inventory/products')).toBe(true);
    expect(isStewardAllowedPath('/inventory/barcode-lookup')).toBe(true);
    expect(isStewardAllowedPath('/sales')).toBe(true);
    expect(isStewardAllowedPath('/orders-queue')).toBe(true);
    expect(isStewardAllowedPath('/orders/abc/pay')).toBe(true);
    expect(isStewardAllowedPath('/inventory/purchase-orders')).toBe(false);
    expect(isStewardAllowedPath('/inventory/stock-movements')).toBe(false);
    expect(canOpenNavPath(SYSTEM_STEWARD_PERMISSION_KEYS, '/sales')).toBe(true);
    expect(resolveStewardNavItems(SYSTEM_STEWARD_PERMISSION_KEYS).map((i) => i.path)).toEqual([
      '/pos',
      '/orders-queue',
      '/inventory/stock-levels',
      '/sales',
      '/customers',
      '/reports',
    ]);
  });

  it('redacts cost from a POS catalog row and keeps selling price', () => {
    expect(
      redactCostFields({
        name: 'Rice',
        sellingPrice: 4000,
        costPrice: 2500,
        average_cost: 2500,
        stockOnHand: 8,
      }),
    ).toEqual({
      name: 'Rice',
      sellingPrice: 4000,
      stockOnHand: 8,
    });
  });

  it('migration 674 seeds the system role and cost-view permission', () => {
    const sql = readRepo('shared/sql/674_rbac_steward_distributor.sql');
    expect(sql).toContain("'Steward / Distributor'");
    expect(sql).toContain("'inventory.cost_view'");
    expect(sql).toContain("'sales.create'");
    expect(sql).not.toMatch(/Steward \/ Distributor[\s\S]*'sales\.read'/);
    const orderSql = readRepo('shared/sql/675_rbac_steward_order_to_payment.sql');
    expect(orderSql).toContain("'orders.create'");
    expect(orderSql).toContain("'orders.pay'");
    const pos = readRepo('samplepos.client/src/pages/pos/POSPage.tsx');
    expect(pos).toContain("useHasPermission('inventory.cost_view')");
    expect(pos).toContain('canViewCost ? (');
    expect(pos).toContain('Avg Margin:');
    expect(pos).toMatch(/\{canViewCost \? \(\s*<div className="flex justify-between text-xs sm:text-sm">\s*<span>Avg Margin:/);
    const search = readRepo('samplepos.client/src/pages/pos/POSProductSearch.tsx');
    expect(search).toContain("useHasPermission('inventory.cost_view')");
    expect(search).toContain('{canViewCost ? (');
    const products = readRepo('samplepos.client/src/pages/inventory/ProductsPage.tsx');
    expect(products).toContain('canViewCost ? (');
    expect(products).toContain('Current Valuation');
    expect(products).toContain('historyData.summary.totalInValue');
    const salesAnalysis = readRepo('samplepos.client/src/pages/reports/SalesAnalysisReportPage.tsx');
    expect(salesAnalysis).toContain("permissions.has('inventory.cost_view')");
    expect(salesAnalysis).toContain("COST_COLUMN_IDS");
    const history = readRepo('SamplePOS.Server/src/modules/products/productHistoryController.ts');
    expect(history).toContain('ownSalesOnlyUserId');
    const sales = readRepo('SamplePOS.Server/src/modules/sales/salesRoutes.ts');
    expect(sales).toContain('saleOwnerUserId(result.sale)');
    const orders = readRepo('SamplePOS.Server/src/modules/orders/ordersRoutes.ts');
    expect(orders).toContain('shouldRestrictSalesToOwnUser');
    expect(orders).toContain('createdBy: scopedOrderCreatorId(req)');
    expect(orders).toContain('You can only access your own orders.');
    expect(
      redactCostFields({
        totalInValue: 1036000,
        currentValuation: 0,
        totalOutValue: 94000,
        avgProfitMargin: 12,
      }),
    ).toEqual({ totalOutValue: 94000 });
  });
});
