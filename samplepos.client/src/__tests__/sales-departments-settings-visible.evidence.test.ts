/**
 * UI visibility evidence — Sales Departments settings use Settings tabs + shared UI.
 * Source / mount proof (no 2FA browser gate).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const root = join(process.cwd());

function read(...parts: string[]) {
  return readFileSync(join(root, ...parts), 'utf8');
}

describe('Sales Departments settings UI visibility', () => {
  it('Settings page exposes Sales Departments as a native Settings tab', () => {
    const settings = read('src/pages/settings/SettingsPage.tsx');
    expect(settings).toContain("value=\"sales-departments\"");
    expect(settings).toContain('data-testid="settings-tab-sales-departments"');
    expect(settings).toContain('Sales Departments');
    expect(settings).toContain('SalesDepartmentsTab');
    expect(read('src/authorization/settingsAccess.ts')).toMatch(/sales_departments\.read/);
    expect(settings).not.toContain('settings-link-sales-departments');
  });

  it('Sales Departments tab uses shared UI resources and deep-link redirects', () => {
    const app = read('src/App.tsx');
    expect(app).toContain('path="/settings/sales-departments"');
    expect(app).toContain('SalesDepartmentsPage');

    const redirect = read('src/pages/settings/SalesDepartmentsPage.tsx');
    expect(redirect).toContain('/settings?tab=sales-departments');

    const tab = read('src/pages/settings/tabs/SalesDepartmentsTab.tsx');
    expect(tab).toContain('data-testid="sales-departments-page"');
    expect(tab).toContain('Sales Departments');
    expect(tab).toContain('Attribution policy');
    expect(tab).toContain('Enable Sales Department reporting');
    expect(tab).toContain('Allow restaurant station → department mapping');
    expect(tab).toContain('Require department attribution');
    expect(tab).toContain('Fallback department');
    expect(tab).toContain("from '../../../components/ui/card'");
    expect(tab).toContain("from '../../../components/ui/switch'");
    expect(tab).toContain("from '../../../components/ui/button'");
    expect(tab).toContain("from '../../../components/ui/input'");
    expect(tab).toContain("from '../../../components/ui/table'");
  });

  it('Register / product / station / category surfaces include department pickers', () => {
    const system = read('src/pages/settings/tabs/SystemSettingsTab.tsx');
    expect(system).toContain('SalesDepartmentSelect');

    const product = read('src/components/products/ProductForm.tsx');
    expect(product).toContain('SalesDepartmentSelect');

    const stations = read('src/pages/restaurant/RestaurantStationsPage.tsx');
    expect(stations).toContain('SalesDepartmentSelect');
    expect(stations).toMatch(/Settings → Sales Departments/);

    const categories = read('src/pages/pricing/CategoriesPage.tsx');
    expect(categories).toContain('SalesDepartmentSelect');
  });
});
