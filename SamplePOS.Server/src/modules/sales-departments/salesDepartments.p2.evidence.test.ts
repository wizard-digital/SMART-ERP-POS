/**
 * P2 evidence — Reports D–F + correction UI + snapshots migration 669.
 */
import { readFileSync } from 'fs';
import { join } from 'path';

const root = join(process.cwd(), '..');

function read(...parts: string[]) {
  return readFileSync(join(root, ...parts), 'utf8');
}

describe('Sales Departments P2 evidence', () => {
  it('MIGRATION_669: station/channel snapshots + expense dept FK', () => {
    const m = read('shared', 'sql', '669_sales_department_p2_snapshots.sql');
    expect(m).toContain('sale_items');
    expect(m).toContain('kitchen_station');
    expect(m).toContain('order_channel');
    expect(m).toContain('expenses');
    expect(m).toContain('sales_department_id');
    expect(m).toContain('INSERT INTO schema_version (version)');
    expect(m).toContain('669');
    const pinned = /CURRENT_SCHEMA_VERSION = (\d+)/.exec(
      read('SamplePOS.Server', 'src', 'constants', 'schemaVersion.ts')
    );
    expect(Number(pinned?.[1])).toBeGreaterThanOrEqual(669);
  });

  it('CORRECTION: list + UI + history API', () => {
    const routes = read(
      'SamplePOS.Server',
      'src',
      'modules',
      'sales-departments',
      'salesDepartmentRoutes.ts'
    );
    expect(routes).toContain("'/corrections'");
    expect(routes).toContain('listCorrectionsForSaleItem');
    expect(routes.indexOf("'/corrections'")).toBeLessThan(routes.indexOf("'/:id'"));

    const ui = read(
      'samplepos.client',
      'src',
      'components',
      'sales-departments',
      'SaleLineDepartmentCorrect.tsx'
    );
    expect(ui).toContain('sales_departments.correct');
    expect(ui).toContain('sales-departments/corrections');
    expect(
      read('samplepos.client', 'src', 'pages', 'SalesPage.tsx')
    ).toContain('SaleLineDepartmentCorrect');
  });

  it('REPORTS_D_E_F: catalog + hub + APIs', () => {
    const catalog = read('shared', 'capabilities', 'planReportCatalog.ts');
    expect(catalog).toContain('report.department_profitability');
    expect(catalog).toContain('report.sales_by_kitchen_station');
    expect(catalog).toContain('report.sales_by_service_channel');
    expect(catalog).toContain("hubKey: 'DEPARTMENT_PROFITABILITY'");
    expect(catalog).toContain("hubKey: 'SALES_BY_KITCHEN_STATION'");
    expect(catalog).toContain("hubKey: 'SALES_BY_SERVICE_CHANNEL'");

    const hub = read('samplepos.client', 'src', 'pages', 'ReportsPage.tsx');
    expect(hub).toContain("reportType === 'DEPARTMENT_PROFITABILITY'");
    expect(hub).toContain("reportType === 'SALES_BY_KITCHEN_STATION'");
    expect(hub).toContain("reportType === 'SALES_BY_SERVICE_CHANNEL'");

    const ctrl = read(
      'SamplePOS.Server',
      'src',
      'modules',
      'reports',
      'reportsController.ts'
    );
    expect(ctrl).toContain("case 'DEPARTMENT_PROFITABILITY'");
    expect(ctrl).toContain("case 'SALES_BY_KITCHEN_STATION'");
    expect(ctrl).toContain("case 'SALES_BY_SERVICE_CHANNEL'");

    const repo = read(
      'SamplePOS.Server',
      'src',
      'modules',
      'reports',
      'reportsRepository.ts'
    );
    expect(repo).toMatch(/Never invents|never invent/i);
    expect(repo).toMatch(/unallocatedExpenses|Unallocated/);
    expect(repo).toContain('si.kitchen_station');
    expect(repo).toContain('s.order_channel');
  });

  it('STAMP: createSale persists kitchen_station + order_channel', () => {
    const salesRepo = read(
      'SamplePOS.Server',
      'src',
      'modules',
      'sales',
      'salesRepository.ts'
    );
    expect(salesRepo).toContain('kitchen_station');
    expect(salesRepo).toContain('order_channel');
    const salesSvc = read(
      'SamplePOS.Server',
      'src',
      'modules',
      'sales',
      'salesService.ts'
    );
    expect(salesSvc).toContain('orderChannel');
    expect(salesSvc).toContain('kitchenStation');
  });

  it('EXPENSE_DEPT: create form + API persist sales_department_id', () => {
    expect(read('shared', 'zod', 'expense.ts')).toContain('salesDepartmentId');
    expect(read('shared', 'types', 'expense.ts')).toContain('salesDepartmentId');
    const form = read(
      'samplepos.client',
      'src',
      'components',
      'expenses',
      'CreateExpenseForm.tsx'
    );
    expect(form).toContain('SalesDepartmentSelect');
    expect(form).toContain('salesDepartmentId');
    const repo = read(
      'SamplePOS.Server',
      'src',
      'repositories',
      'expenseRepository.ts'
    );
    expect(repo).toContain('sales_department_id');
    const ctrl = read(
      'SamplePOS.Server',
      'src',
      'controllers',
      'expenseController.ts'
    );
    expect(ctrl).toContain('sales_department_id');
  });

  it('MANDATORY_UX: BusinessError ERR_SALES_DEPT_MANDATORY + POS handler', () => {
    const ssot = read('shared', 'domain', 'salesDepartmentAttributionSsot.ts');
    expect(ssot).toContain('ERR_SALES_DEPT_MANDATORY');
    const salesSvc = read(
      'SamplePOS.Server',
      'src',
      'modules',
      'sales',
      'salesService.ts'
    );
    expect(salesSvc).toContain("ERR_SALES_DEPT_MANDATORY");
    expect(salesSvc).toContain('BusinessError');
    const pos = read('samplepos.client', 'src', 'pages', 'pos', 'POSPage.tsx');
    expect(pos).toContain("ERR_SALES_DEPT_MANDATORY");
    expect(pos).toContain('Sales Department Required');
  });
});
