import { describe, expect, it } from 'vitest';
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
} from './salesDepartmentAttributionSsot';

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

  it('precedence: product → category → register → station(opt-in) → fallback → unassigned', () => {
    expect(
      resolveSaleLineAttribution(
        { productDefaultDepartmentId: BAR.id },
        byId,
        policyOff
      ).attributionSource
    ).toBe('PRODUCT');

    expect(
      resolveSaleLineAttribution(
        { categoryDefaultDepartmentId: FOOD.id },
        byId,
        policyOff
      ).attributionSource
    ).toBe('CATEGORY');

    expect(
      resolveSaleLineAttribution(
        { registerDefaultDepartmentId: BAR.id },
        byId,
        policyOff
      ).attributionSource
    ).toBe('REGISTER');

    // Station ignored when disabled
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

    expect(
      resolveSaleLineAttribution(
        {},
        byId,
        { ...policyOff, fallbackDepartmentId: BAR.id }
      ).attributionSource
    ).toBe('FALLBACK');

    const u = resolveSaleLineAttribution({}, byId, policyOff);
    expect(u.attributionSource).toBe('UNASSIGNED');
    expect(u.unresolved).toBe(true);
    expect(u.salesDepartmentId).toBeNull();
  });

  it('does not use archived departments for defaults', () => {
    const r = resolveSaleLineAttribution(
      { productDefaultDepartmentId: ARCHIVED.id },
      byId,
      policyOff
    );
    expect(r.attributionSource).toBe('UNASSIGNED');
  });

  it('preserves offline stamps and does not re-resolve', () => {
    const r = resolveSaleLineAttribution(
      {
        preserved: {
          salesDepartmentId: BAR.id,
          salesDepartmentCode: 'BAR',
          salesDepartmentName: 'Bar',
          attributionSource: 'PRODUCT',
          productCategoryId: 'c1',
          productCategoryName: 'Beer',
        },
        productDefaultDepartmentId: FOOD.id,
      },
      byId,
      policyOff
    );
    expect(r.salesDepartmentId).toBe(BAR.id);
    expect(r.attributionSource).toBe('PRODUCT');
    expect(r.productCategoryName).toBe('Beer');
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
    expect(categoryReportLabel({ productCategoryName: 'Electronics' })).toBe('Electronics');
    expect(departmentReportLabel({})).toBe(LEGACY_DEPARTMENT_LABEL);
    expect(departmentReportLabel({ attributionSource: 'UNASSIGNED' })).toBe(
      UNASSIGNED_DEPARTMENT_LABEL
    );
    expect(departmentReportLabel({ salesDepartmentName: 'Spa' })).toBe('Spa');
  });

});
