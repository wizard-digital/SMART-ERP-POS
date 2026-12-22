/**
 * P1b evidence — Report C wiring + default mapping surfaces.
 */
import { readFileSync } from 'fs';
import { join } from 'path';

const root = join(process.cwd(), '..');

function read(...parts: string[]) {
  return readFileSync(join(root, ...parts), 'utf8');
}

describe('Sales Departments P1b evidence', () => {
  it('BUSINESS_PERFORMANCE includes revenueByDepartment (Report C)', () => {
    const svc = read('SamplePOS.Server', 'src', 'services', 'businessReportService.ts');
    expect(svc).toContain('revenueByDepartment');
    expect(svc).toContain('getSalesByDepartment');
    expect(svc).toContain('contributionPct');

    const page = read(
      'samplepos.client',
      'src',
      'pages',
      'reports',
      'BusinessPerformancePage.tsx'
    );
    expect(page).toContain('DEPARTMENTS');
    expect(page).toContain('Section 2b — Sales Departments');
  });

  it('HUB has dedicated Sales by Department + matrix layouts', () => {
    const hub = read('samplepos.client', 'src', 'pages', 'ReportsPage.tsx');
    expect(hub).toContain("reportType === 'SALES_BY_DEPARTMENT'");
    expect(hub).toContain("reportType === 'DEPARTMENT_CATEGORY_MATRIX'");
    expect(hub).toContain("'SALES_BY_DEPARTMENT'");
  });

  it('DEFAULT pickers: product, category, cash register, station', () => {
    expect(
      read('samplepos.client', 'src', 'components', 'products', 'ProductForm.tsx')
    ).toContain('SalesDepartmentSelect');
    expect(
      read('samplepos.client', 'src', 'pages', 'pricing', 'CategoriesPage.tsx')
    ).toContain('SalesDepartmentSelect');
    expect(
      read('samplepos.client', 'src', 'pages', 'settings', 'tabs', 'SystemSettingsTab.tsx')
    ).toContain('defaultSalesDepartmentId');
    expect(
      read('SamplePOS.Server', 'src', 'modules', 'cash-register', 'cashRegisterRoutes.ts')
    ).toContain('defaultSalesDepartmentId');
    const stations = read(
      'samplepos.client',
      'src',
      'pages',
      'restaurant',
      'RestaurantStationsPage.tsx'
    );
    expect(stations).toContain('SalesDepartmentSelect');
    expect(stations).toContain('defaultSalesDepartmentId');
    const repo = read(
      'SamplePOS.Server',
      'src',
      'modules',
      'restaurant',
      'restaurantRepository.ts'
    );
    expect(repo).toContain('default_sales_department_id');
  });

  it('POLICY UI exposes fallback department picker', () => {
    // Settings → Sales Departments tab owns the policy UI; the old page only redirects.
    const page = read(
      'samplepos.client',
      'src',
      'pages',
      'settings',
      'SalesDepartmentsPage.tsx'
    );
    expect(page).toContain('<Navigate to="/settings?tab=sales-departments" replace />');
    const tab = read(
      'samplepos.client',
      'src',
      'pages',
      'settings',
      'tabs',
      'SalesDepartmentsTab.tsx'
    );
    expect(tab).toMatch(
      /<SalesDepartmentSelect[\s\S]*?value=\{policy\.fallbackDepartmentId\}[\s\S]*?onChange=\{\(id\) => policyMut\.mutate\(\{ fallbackDepartmentId: id \}\)\}[\s\S]*?emptyLabel="No fallback \(Unassigned\)"/
    );
  });

  it('OFFLINE stamp resolves from local caches (or UNRESOLVED_OFFLINE)', () => {
    const resolve = read(
      'samplepos.client',
      'src',
      'lib',
      'resolveOfflineSaleLineAttribution.ts'
    );
    expect(resolve).toContain('UNRESOLVED_OFFLINE');
    expect(resolve).toContain('resolveSaleLineAttribution');
    const retail = read('samplepos.client', 'src', 'hooks', 'useOfflineMode.ts');
    expect(retail).toContain('resolveOfflineSaleLineAttribution');
    const foh = read('samplepos.client', 'src', 'lib', 'restaurantOfflineOps.ts');
    expect(foh).toContain('resolveOfflineSaleLineAttribution');
  });

  it('generate switch routes hub keys to department APIs', () => {
    const ctrl = read(
      'SamplePOS.Server',
      'src',
      'modules',
      'reports',
      'reportsController.ts'
    );
    expect(ctrl).toContain("case 'SALES_BY_DEPARTMENT'");
    expect(ctrl).toContain("case 'DEPARTMENT_CATEGORY_MATRIX'");
  });
});
