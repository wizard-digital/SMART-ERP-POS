/**
 * P1 Sales Departments — forensic evidence (schema + SSOT + wiring).
 * Does not hit production. No hardcoded business-type department seeds.
 */
import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { CURRENT_SCHEMA_VERSION } from '../../constants/schemaVersion.js';
import {
  resolveSaleLineAttribution,
  hasPreservedAttribution,
  categoryReportLabel,
  LEGACY_CATEGORY_LABEL,
} from '../../../../shared/domain/salesDepartmentAttributionSsot.js';

const root = join(process.cwd(), '..');
const sql = (...parts: string[]) => join(root, 'shared', 'sql', ...parts);

function read(path: string): string {
  return readFileSync(path, 'utf8');
}

describe('Sales Departments P1 evidence', () => {
  it('SCHEMA_669: CURRENT_SCHEMA_VERSION includes migrations 665–669, which exist', () => {
    expect(CURRENT_SCHEMA_VERSION).toBeGreaterThanOrEqual(669);
    for (const f of [
      '665_sales_departments.sql',
      '666_sales_department_defaults.sql',
      '667_sale_line_department_category_snapshots.sql',
      '668_sales_department_attribution_corrections.sql',
      '669_sales_department_p2_snapshots.sql',
    ]) {
      expect(existsSync(sql(f))).toBe(true);
      const body = read(sql(f));
      expect(body).toMatch(/INSERT INTO schema_version \(version\)/);
    }
  });

  it('NO_SEED: migrations do not INSERT hotel/supermarket/pharmacy department names', () => {
    const banned = [
      'Accommodation',
      'Restaurant',
      'Spa',
      'Groceries',
      'Electronics',
      'Pharmacy',
      'Prescription',
      'Plumbing',
      'Building Materials',
    ];
    for (const f of [
      '665_sales_departments.sql',
      '666_sales_department_defaults.sql',
      '667_sale_line_department_category_snapshots.sql',
      '668_sales_department_attribution_corrections.sql',
    ]) {
      const body = read(sql(f));
      for (const name of banned) {
        expect(body.includes(`'${name}'`) || body.includes(`"${name}"`)).toBe(false);
      }
      expect(body).not.toMatch(/INSERT INTO sales_departments\s*\(/i);
    }
  });

  it('FK_TYPES: users(id), product_categories(id), cash_registers defensive FK', () => {
    const m665 = read(sql('665_sales_departments.sql'));
    expect(m665).toContain('REFERENCES users(id)');
    expect(m665).toContain('REFERENCES sales_departments(id)');
    expect(m665).toContain('fk_sales_departments_default_register');

    const m666 = read(sql('666_sales_department_defaults.sql'));
    expect(m666).toContain('REFERENCES sales_departments(id)');
    expect(m666).toContain('sales_department_station_mapping_enabled BOOLEAN NOT NULL DEFAULT FALSE');
    expect(m666).toContain('sales_department_mandatory_attribution BOOLEAN NOT NULL DEFAULT FALSE');
  });

  it('SNAPSHOTS: sale_items has department + category snapshot columns', () => {
    const m667 = read(sql('667_sale_line_department_category_snapshots.sql'));
    for (const col of [
      'sales_department_id',
      'sales_department_code',
      'sales_department_name',
      'sales_department_attribution_source',
      'product_category_id',
      'product_category_name',
      'UNRESOLVED_OFFLINE',
      'LEGACY',
    ]) {
      expect(m667).toContain(col);
    }
  });

  it('OFFLINE_PRESERVE: sync preserves stamps; unresolved offline does not invent', () => {
    const replayer = read(
      join(root, 'SamplePOS.Server', 'src', 'modules', 'pos', 'posEventReplayer.ts')
    );
    expect(replayer).toContain('salesDepartmentPreserved');
    expect(replayer).toContain('UNRESOLVED_OFFLINE');

    const offline = read(
      join(root, 'samplepos.client', 'src', 'hooks', 'useOfflineMode.ts')
    );
    expect(offline).toContain('resolveOfflineSaleLineAttribution');
    const offlineResolve = read(
      join(root, 'samplepos.client', 'src', 'lib', 'resolveOfflineSaleLineAttribution.ts')
    );
    expect(offlineResolve).toContain('UNRESOLVED_OFFLINE');

    const r = resolveSaleLineAttribution(
      {
        preserved: { attributionSource: 'UNRESOLVED_OFFLINE', salesDepartmentId: null },
        productDefaultDepartmentId: 'dept-food',
      },
      new Map([
        [
          'dept-food',
          { id: 'dept-food', code: 'FOOD', name: 'Food', isActive: true },
        ],
      ]),
      {
        stationMappingEnabled: false,
        mandatoryAttribution: false,
        fallbackDepartmentId: null,
      }
    );
    expect(r.salesDepartmentId).toBeNull();
    expect(r.attributionSource).toBe('UNRESOLVED_OFFLINE');
    expect(hasPreservedAttribution({ attributionSource: 'UNRESOLVED_OFFLINE' })).toBe(true);
  });

  it('CATEGORY_LEGACY: never pretends live category is historical', () => {
    expect(categoryReportLabel({})).toBe(LEGACY_CATEGORY_LABEL);
    const repo = read(
      join(root, 'SamplePOS.Server', 'src', 'modules', 'reports', 'reportsRepository.ts')
    );
    expect(repo).toContain('Uncategorized (Legacy)');
    expect(repo).toContain('product_category_name');
    // getSalesByCategory must not GROUP BY live p.category anymore
    const byCategoryBlock = repo.slice(
      repo.indexOf('async getSalesByCategory'),
      repo.indexOf('async getSalesByDepartment')
    );
    expect(byCategoryBlock).not.toMatch(/GROUP BY COALESCE\(p\.category/);
  });

  it('REFUND_SSOT: department report nets refunds without refunded_qty double-count', () => {
    const repo = read(
      join(root, 'SamplePOS.Server', 'src', 'modules', 'reports', 'reportsRepository.ts')
    );
    const block = repo.slice(
      repo.indexOf('async getSalesByDepartment'),
      repo.indexOf('async getDepartmentCategoryMatrix')
    );
    expect(block).toContain('sale_refund_items');
    expect(block).toContain('COALESCE(g.gross_revenue, 0) - COALESCE(r.refund_amount, 0)');
    expect(block).toContain('FULL OUTER JOIN refunds');
    expect(block).not.toContain('refunded_qty');
    expect(block).toContain("NOT IN ('VOID', 'REFUNDED', 'VOIDED_BY_RETURN')");
  });

  it('WIRING: createSale + routes + permissions + audit entity', () => {
    const sales = read(
      join(root, 'SamplePOS.Server', 'src', 'modules', 'sales', 'salesService.ts')
    );
    expect(sales).toContain('salesDepartmentService.resolveLinesForSale');

    const server = read(join(root, 'SamplePOS.Server', 'src', 'server.ts'));
    expect(server).toContain("'/api/sales-departments'");

    const perms = read(join(root, 'SamplePOS.Server', 'src', 'rbac', 'permissions.ts'));
    expect(perms).toContain('sales_departments.read');
    expect(perms).toContain('sales_departments.manage');

    const audit = read(join(root, 'shared', 'types', 'audit.ts'));
    expect(audit).toContain("'SALES_DEPARTMENT'");
  });

  it('STATION_DEFAULT_OFF: station mapping disabled by default', () => {
    const m666 = read(sql('666_sales_department_defaults.sql'));
    expect(m666).toMatch(
      /sales_department_station_mapping_enabled BOOLEAN NOT NULL DEFAULT FALSE/
    );
  });
});
