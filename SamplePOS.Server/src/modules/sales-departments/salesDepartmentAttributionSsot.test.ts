/**
 * Attribution SSOT unit tests (Jest — shared vitest path not in client include).
 */
import {
  assertMandatoryAttribution,
  categoryReportLabel,
  departmentReportLabel,
  hasPreservedAttribution,
  LEGACY_CATEGORY_LABEL,
  LEGACY_DEPARTMENT_LABEL,
  resolveSaleLineAttribution,
  UNASSIGNED_DEPARTMENT_LABEL,
  type SalesDepartmentRef,
} from '../../../../shared/domain/salesDepartmentAttributionSsot.js';

const BAR: SalesDepartmentRef = {
  id: 'dept-bar',
  code: 'BAR',
  name: 'Bar',
  isActive: true,
};
const FOOD: SalesDepartmentRef = {
  id: 'dept-food',
  code: 'FOOD',
  name: 'Food',
  isActive: true,
};
const ARCHIVED: SalesDepartmentRef = {
  id: 'dept-old',
  code: 'OLD',
  name: 'Old',
  isActive: false,
  archivedAt: '2026-01-01',
};

const byId = new Map<string, SalesDepartmentRef>([
  [BAR.id, BAR],
  [FOOD.id, FOOD],
  [ARCHIVED.id, ARCHIVED],
]);

const policyOff = {
  stationMappingEnabled: false,
  mandatoryAttribution: false,
  fallbackDepartmentId: null as string | null,
};

describe('salesDepartmentAttributionSsot', () => {
  it('precedence: explicit beats product/category/register/station', () => {
    const r = resolveSaleLineAttribution(
      {
        explicitDepartmentId: BAR.id,
        productDefaultDepartmentId: FOOD.id,
        categoryDefaultDepartmentId: FOOD.id,
        registerDefaultDepartmentId: FOOD.id,
        stationDefaultDepartmentId: FOOD.id,
        productCategoryId: 'cat-1',
        productCategoryName: 'Beer',
      },
      byId,
      { ...policyOff, stationMappingEnabled: true, fallbackDepartmentId: FOOD.id }
    );
    expect(r.attributionSource).toBe('EXPLICIT');
    expect(r.salesDepartmentId).toBe(BAR.id);
    expect(r.productCategoryName).toBe('Beer');
  });

  it('station mapping ignored unless tenant enables it', () => {
    expect(
      resolveSaleLineAttribution(
        { stationDefaultDepartmentId: FOOD.id },
        byId,
        policyOff
      ).attributionSource
    ).toBe('UNASSIGNED');
    expect(
      resolveSaleLineAttribution(
        { stationDefaultDepartmentId: FOOD.id },
        byId,
        { ...policyOff, stationMappingEnabled: true }
      ).attributionSource
    ).toBe('STATION');
  });

  it('preserves UNRESOLVED_OFFLINE without inventing from server defaults', () => {
    const r = resolveSaleLineAttribution(
      {
        preserved: {
          attributionSource: 'UNRESOLVED_OFFLINE',
          salesDepartmentId: null,
        },
        productDefaultDepartmentId: FOOD.id,
      },
      byId,
      policyOff
    );
    expect(r.attributionSource).toBe('UNRESOLVED_OFFLINE');
    expect(r.salesDepartmentId).toBeNull();
    expect(hasPreservedAttribution({ attributionSource: 'UNRESOLVED_OFFLINE' })).toBe(true);
  });

  it('does not use archived departments for defaults', () => {
    const r = resolveSaleLineAttribution(
      { productDefaultDepartmentId: ARCHIVED.id },
      byId,
      policyOff
    );
    expect(r.attributionSource).toBe('UNASSIGNED');
  });

  it('mandatory attribution fails closed', () => {
    expect(() =>
      assertMandatoryAttribution(
        [resolveSaleLineAttribution({}, byId, policyOff)],
        { ...policyOff, mandatoryAttribution: true }
      )
    ).toThrow(/mandatory/i);
  });

  it('report labels never invent live category/department', () => {
    expect(categoryReportLabel({})).toBe(LEGACY_CATEGORY_LABEL);
    expect(departmentReportLabel({})).toBe(LEGACY_DEPARTMENT_LABEL);
    expect(departmentReportLabel({ attributionSource: 'UNASSIGNED' })).toBe(
      UNASSIGNED_DEPARTMENT_LABEL
    );
  });
});
